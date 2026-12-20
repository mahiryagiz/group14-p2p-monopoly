// State sync (owner: Eren). Keeps every peer's copy of the game identical, with no server.
//
// A move travels as an ACTION message { type, from, seq, payload, hash }:
//   - seq puts the moves in one order: every peer applies move 1, 2, 3 … with no gaps or repeats.
//     Moves that arrive early wait in a buffer until the moves before them are in.
//   - hash is the hash of the state after the move, so a peer that reaches a different state notices.
//   - Every peer checks every move with the same rules (validateAction), so a forged or
//     out-of-turn move is refused by all of them, not by a central server.
// A peer that joins late, misses a move or disagrees asks for a SNAPSHOT of the whole state.
// The coordinator (the first active, connected player; before the game, the room creator)
// settles conflicts and announces players who disconnect, so every peer reaches the same result.

import { applyAction, validateAction } from '../game/rules.js';

const GAP_TIMEOUT_MS = 1500;
const HASH_HISTORY = 50;

const failure = (code, message) => ({ code, message });
const syncEvent = (message) => ({ type: 'sync', message });

/**
 * @param net the P2P network from src/net/peer.js
 * @param options.gapTimeoutMs how long to wait for a missing move before asking for a snapshot
 */
export function createSync(net, { gapTimeoutMs = GAP_TIMEOUT_MS } = {}) {
  let state = null;
  let seq = 0;
  let hash = hashState(null);
  const hashes = new Map([[0, hash]]); // seq -> hash after that move, for recent moves

  let roomCode = null;
  let hostId = null;
  let left = false;
  let syncing = false; // waiting for a snapshot
  let snapshotFrom = null;
  let snapshotTimer = null;
  let gapTimer = null;

  const peers = new Map(); // id -> name, everyone in the room including this peer
  const pending = new Map(); // seq -> ACTION message that arrived before its turn
  const departed = new Set(); // peers that disconnected; announced once the coordinator can
  const stateListeners = [];
  const trafficListeners = [];

  const selfId = () => net.selfId();
  const nameOf = (id) => peers.get(id) ?? 'a peer';

  /** Every peer works this out from the same shared state, so they all pick the same one. */
  function coordinator() {
    if (state?.phase === 'playing') {
      const player = state.players.find((p) => p.status === 'active' && peers.has(p.id));
      if (player) return player.id;
    }
    if (hostId && peers.has(hostId)) return hostId;
    return [...peers.keys()].sort()[0];
  }

  /** The game's rules, plus: only the room creator may start a game. */
  function check(action, from) {
    if (action?.type === 'START_GAME' && from !== hostId) {
      return failure('NOT_HOST', 'Only the room creator can start the game.');
    }
    return validateAction(state, action, from);
  }

  // ---------- what the UI sees ----------

  function peerList() {
    const list = [...peers].map(([id, name]) => ({ id, name }));
    return list.sort((a, b) => (b.id === hostId) - (a.id === hostId)); // room creator first
  }

  const view = (events = []) => ({
    mode: 'online',
    state,
    seq,
    hash,
    events,
    peers: peerList(),
    selfId: selfId(),
    hostId,
    roomCode,
    syncing,
  });

  const emit = (events = []) => stateListeners.forEach((callback) => callback(view(events)));
  const traffic = (entry) => trafficListeners.forEach((callback) => callback(entry));

  // ---------- sending ----------

  function send(type, payload, to) {
    const message = { type, from: selfId(), seq, payload, hash };
    if (to) net.send(to, message);
    else net.broadcast(message);
    traffic({ direction: 'out', type, action: type === 'ACTION' ? payload.type : undefined, seq: type === 'ACTION' ? seq : undefined, peerId: to });
  }

  function commit(nextState, nextSeq) {
    state = nextState;
    seq = nextSeq;
    hash = hashState(state);
    hashes.set(seq, hash);
    hashes.delete(seq - HASH_HISTORY);
  }

  /** Validates and applies a move made on this peer, then tells everyone. */
  function dispatch(action) {
    if (left) return failure('LEFT', 'You have left this room.');
    if (!roomCode) return failure('NOT_CONNECTED', 'Create or join a room first.');
    if (syncing) return failure('SYNCING', 'Catching up with the other players. Try again in a moment.');
    const problem = check(action, selfId());
    if (problem) return problem;

    const result = applyAction(state, action);
    commit(result.state, seq + 1);
    send('ACTION', action);
    emit(result.events);
    return null;
  }

  // ---------- receiving ----------

  function receive(message) {
    if (left || !isMessage(message) || message.from === selfId()) return;
    const isAction = message.type === 'ACTION';
    traffic({ direction: 'in', type: message.type, action: isAction ? message.payload?.type : undefined, seq: isAction ? message.seq : undefined, peerId: message.from });

    if (isAction) receiveAction(message);
    else if (message.type === 'SNAPSHOT_REQUEST') {
      if (!syncing) send('SNAPSHOT', { state, seq }, message.from); // never hand out a stale copy
    }
    else if (message.type === 'SNAPSHOT') receiveSnapshot(message);
    // HELLO, PEERS and LEAVE belong to the network layer.
  }

  function receiveAction(message) {
    if (typeof message.hash !== 'string' || !message.payload || typeof message.payload !== 'object') return;

    if (message.seq <= seq) {
      // Already have a move with this number: a repeat is fine, a different move is a conflict.
      const known = hashes.get(message.seq);
      if (known && known !== message.hash) resolveConflict(`${nameOf(message.from)} disagrees about move #${message.seq}`);
      return;
    }
    if (syncing || message.seq > seq + 1) {
      pending.set(message.seq, message);
      waitForGap();
      return;
    }
    applyRemote(message);
    drainPending();
  }

  /** Applies a move from another peer. Returns false when the move is refused. */
  function applyRemote(message) {
    const problem = check(message.payload, message.from);
    if (problem) {
      emit([syncEvent(`Refused a move from ${nameOf(message.from)}: ${problem.message}`)]);
      return false;
    }
    const result = applyAction(state, message.payload);
    commit(result.state, message.seq);
    emit(result.events);
    if (hash !== message.hash) resolveConflict(`state differs from ${nameOf(message.from)} after move #${message.seq}`);
    return true;
  }

  /** Applies buffered moves that are now next in line. */
  function drainPending() {
    while (!syncing && pending.has(seq + 1)) {
      const message = pending.get(seq + 1);
      pending.delete(seq + 1);
      if (!applyRemote(message)) break;
    }
    for (const n of pending.keys()) if (n <= seq) pending.delete(n);
    if (pending.size === 0) {
      clearTimeout(gapTimer);
      gapTimer = null;
    } else {
      waitForGap();
    }
    announceDepartures();
  }

  function waitForGap() {
    if (gapTimer) return;
    gapTimer = setTimeout(() => {
      gapTimer = null;
      if (pending.size && !syncing) requestSnapshot(`move #${seq + 1} never arrived`);
    }, gapTimeoutMs);
  }

  // ---------- snapshots ----------

  function requestSnapshot(reason, from) {
    if (syncing || left) return;
    const others = [...peers.keys()].filter((id) => id !== selfId()).sort();
    const target = from ?? (coordinator() !== selfId() ? coordinator() : others[0]);
    if (!target) return;
    syncing = true;
    snapshotFrom = target;
    send('SNAPSHOT_REQUEST', {}, target);
    // No answer (the peer is itself catching up, or gone): ask someone else.
    snapshotTimer = setTimeout(() => {
      const asked = snapshotFrom;
      syncing = false;
      snapshotFrom = null;
      const next = [...peers.keys()].filter((id) => id !== selfId() && id !== asked).sort()[0];
      if (next) requestSnapshot(`${nameOf(asked)} did not answer`, next);
      else emit();
    }, gapTimeoutMs * 2);
    emit(reason ? [syncEvent(`Out of sync (${reason}). Asking ${nameOf(target)} for the game state.`)] : []);
  }

  /** The coordinator's copy wins: it sends it to everyone, the others ask it for it. */
  function resolveConflict(reason) {
    if (selfId() === coordinator()) {
      send('SNAPSHOT', { state, seq });
      emit([syncEvent(`Conflict (${reason}). Sent my state to everyone.`)]);
    } else {
      requestSnapshot(reason, coordinator());
    }
  }

  function receiveSnapshot(message) {
    if (!syncing && message.from !== coordinator()) return; // nobody asked for it
    const { state: snapshot, seq: snapshotSeq } = message.payload ?? {};
    if (!Number.isInteger(snapshotSeq) || snapshotSeq < 0) return;
    if (snapshot !== null && typeof snapshot !== 'object') return;
    if (hashState(snapshot) !== message.hash) return; // damaged on the way

    hashes.clear();
    commit(snapshot, snapshotSeq);
    syncing = false;
    snapshotFrom = null;
    clearTimeout(snapshotTimer);
    emit(snapshotSeq ? [syncEvent(`Synced with ${nameOf(message.from)} at move #${snapshotSeq}.`)] : []);
    drainPending();
  }

  // ---------- peers coming and going ----------

  net.onMessage(receive);

  /**
   * Only the coordinator announces departures, so each PLAYER_LEFT is made once. It checks
   * again after every leave, move and snapshot, so a departure it could not announce at once
   * (it was catching up, or was not yet coordinator) is announced as soon as it can.
   */
  function announceDepartures() {
    for (const id of departed) {
      if (syncing || left || state?.phase !== 'playing' || selfId() !== coordinator()) return;
      const player = state.players.find((p) => p.id === id);
      if (player?.status === 'active' && !peers.has(id)) dispatch({ type: 'PLAYER_LEFT', id });
    }
  }

  net.onPeerJoin(({ id, name }) => {
    peers.set(id, name);
    departed.delete(id);
    emit();
  });

  net.onPeerLeave((id) => {
    if (!peers.has(id)) return;
    const name = nameOf(id);
    peers.delete(id);
    departed.add(id);
    if (syncing && snapshotFrom === id) {
      clearTimeout(snapshotTimer);
      syncing = false;
      snapshotFrom = null;
      requestSnapshot(`${name} left before answering`);
    }
    emit();
    announceDepartures();
  });

  return {
    async createRoom(name) {
      const code = await net.createRoom(name);
      roomCode = code;
      hostId = selfId();
      peers.set(selfId(), name);
      emit();
      return code;
    },

    async joinRoom(code, name) {
      const joined = await net.joinRoom(code, name);
      roomCode = joined.code ?? code;
      hostId = joined.hostId;
      peers.set(selfId(), name);
      requestSnapshot(null, hostId); // pick up a game that is already running
      emit();
      return joined;
    },

    dispatch,

    onState(callback) {
      stateListeners.push(callback);
      callback(view());
    },

    onTraffic(callback) {
      trafficListeners.push(callback);
    },

    leave() {
      if (left) return;
      left = true;
      clearTimeout(gapTimer);
      clearTimeout(snapshotTimer);
      net.close();
    },
  };
}

function isMessage(message) {
  return (
    message !== null &&
    typeof message === 'object' &&
    typeof message.type === 'string' &&
    typeof message.from === 'string' &&
    Number.isInteger(message.seq) &&
    message.seq >= 0
  );
}

/** Short hash of a game state. Keys are sorted, so equal states always hash the same. */
export function hashState(value) {
  const text = canonical(value);
  let h = 0x811c9dc5; // FNV-1a, 32 bit
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
