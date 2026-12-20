import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSync, hashState } from '../src/sync/sync.js';

/**
 * An in-memory stand-in for src/net/peer.js. Messages wait in a queue until flush(),
 * so a test can deliver them late, out of order, twice, or not at all.
 */
function createHub() {
  const nodes = new Map(); // id -> { name, handlers }
  const queue = [];
  const sent = [];
  let hostId = null;

  function net(id) {
    const node = { name: null, handlers: { message: [], join: [], leave: [] } };
    const api = {
      async createRoom(name) {
        node.name = name;
        hostId = id;
        nodes.set(id, node);
        return 'ROOM1';
      },
      async joinRoom(code, name) {
        if (code !== 'ROOM1' || !hostId) throw new Error('No room with that code.');
        node.name = name;
        for (const [otherId, other] of nodes) {
          other.handlers.join.forEach((cb) => cb({ id, name }));
          node.handlers.join.forEach((cb) => cb({ id: otherId, name: other.name }));
        }
        nodes.set(id, node);
        return { hostId, code };
      },
      send(to, message) {
        const copy = JSON.parse(JSON.stringify(message)); // like a real data channel
        queue.push({ to, message: copy });
        sent.push(copy);
      },
      broadcast(message) {
        for (const otherId of nodes.keys()) if (otherId !== id) api.send(otherId, message);
      },
      close() {
        if (!nodes.delete(id)) return;
        for (const other of nodes.values()) other.handlers.leave.forEach((cb) => cb(id));
      },
      selfId: () => id,
      onMessage: (cb) => node.handlers.message.push(cb),
      onPeerJoin: (cb) => node.handlers.join.push(cb),
      onPeerLeave: (cb) => node.handlers.leave.push(cb),
    };
    return api;
  }

  function deliver(to, message) {
    nodes.get(to)?.handlers.message.forEach((cb) => cb(message));
  }

  /** Delivers everything queued, including replies, until the queue is empty. */
  function flush({ reverse = false, drop = () => false } = {}) {
    while (queue.length) {
      const batch = queue.splice(0);
      if (reverse) batch.reverse();
      for (const { to, message } of batch) if (!drop(to, message)) deliver(to, message);
    }
  }

  return { net, flush, deliver, queue, sent };
}

const NAMES = { a: 'Ali', b: 'Ayşe', c: 'Can', d: 'Deniz' };

/** Opens a room: the first id creates it, the others join one by one. */
async function openRoom(ids, options) {
  const hub = createHub();
  const peers = {};
  for (const [index, id] of ids.entries()) {
    const sync = createSync(hub.net(id), options);
    const peer = { sync, view: null, events: [] };
    sync.onState((view) => {
      peer.view = view;
      peer.events.push(...view.events);
    });
    if (index === 0) await sync.createRoom(NAMES[id]);
    else await sync.joinRoom('ROOM1', NAMES[id]);
    hub.flush();
    peers[id] = peer;
  }
  return { hub, peers };
}

/** The room creator starts a game with everyone in its waiting room. */
function startGame({ hub, peers }, hostId = 'a') {
  const players = peers[hostId].view.peers.map(({ id, name }) => ({ id, name }));
  expect(peers[hostId].sync.dispatch({ type: 'START_GAME', players })).toBeNull();
  hub.flush();
}

const roll = (d1, d2) => ({ type: 'ROLL_DICE', d1, d2 });
const END = { type: 'END_TURN' };

function expectInSync(peers, ids = Object.keys(peers)) {
  const [first, ...rest] = ids.map((id) => peers[id].view);
  for (const view of rest) {
    expect(view.seq).toBe(first.seq);
    expect(view.hash).toBe(first.hash);
    expect(view.state).toEqual(first.state);
    expect(view.syncing).toBe(false);
  }
  expect(first.hash).toBe(hashState(first.state));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('hashState', () => {
  it('ignores key order and changes when the state changes', () => {
    expect(hashState({ x: 1, y: [1, 2] })).toBe(hashState({ y: [1, 2], x: 1 }));
    expect(hashState({ x: 1 })).not.toBe(hashState({ x: 2 }));
    expect(hashState(null)).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe('room', () => {
  it('lists everyone with the room creator first', async () => {
    const { peers } = await openRoom(['b', 'a', 'c']);
    for (const id of ['a', 'b', 'c']) {
      expect(peers[id].view.peers.map((p) => p.id)).toEqual(['b', 'a', 'c']);
      expect(peers[id].view.hostId).toBe('b');
    }
  });

  it('refuses moves before a room is joined', () => {
    const sync = createSync(createHub().net('a'));
    expect(sync.dispatch(END).code).toBe('NOT_CONNECTED');
  });
});

describe('keeping peers in sync', () => {
  it('gives every peer the same state, seq and hash after a series of moves', async () => {
    const room = await openRoom(['a', 'b', 'c']);
    const { hub, peers } = room;
    startGame(room);

    for (const [id, action] of [['a', roll(2, 3)], ['a', { type: 'BUY' }], ['a', END], ['b', roll(1, 2)], ['b', END]]) {
      expect(peers[id].sync.dispatch(action)).toBeNull();
      hub.flush();
    }

    expectInSync(peers);
    expect(peers.c.view.seq).toBe(6);
    expect(peers.c.view.state.owners[5]).toBe('a');
  });

  it('refuses an out-of-turn move on the spot and sends nothing', async () => {
    const room = await openRoom(['a', 'b']);
    startGame(room);
    const before = room.hub.sent.length;

    expect(room.peers.b.sync.dispatch(roll(1, 1)).code).toBe('NOT_YOUR_TURN');
    expect(room.hub.sent.length).toBe(before);
  });

  it('applies moves that arrive out of order in seq order', async () => {
    const room = await openRoom(['a', 'b', 'c']);
    const { hub, peers } = room;
    startGame(room);

    peers.a.sync.dispatch(roll(2, 3)); // seq 2
    peers.a.sync.dispatch(END); // seq 3
    hub.flush({ reverse: true }); // END_TURN reaches b and c before ROLL_DICE

    expectInSync(peers);
    expect(peers.c.view.seq).toBe(3);
  });

  it('ignores a message that arrives twice', async () => {
    const room = await openRoom(['a', 'b']);
    const { hub, peers } = room;
    startGame(room);

    peers.a.sync.dispatch(roll(2, 3));
    const message = hub.queue[0].message;
    hub.flush();
    hub.deliver('b', message);

    expect(peers.b.view.seq).toBe(2);
    expectInSync(peers);
  });
});

describe('error handling', () => {
  it('refuses a forged move from a player whose turn it is not', async () => {
    const room = await openRoom(['a', 'b', 'c']);
    const { hub, peers } = room;
    startGame(room);
    const { seq, hash } = peers.c.view;

    hub.deliver('c', { type: 'ACTION', from: 'b', seq: seq + 1, payload: roll(6, 6), hash: 'forged' });

    expect(peers.c.view.seq).toBe(seq);
    expect(peers.c.view.hash).toBe(hash);
    expect(peers.c.events.at(-1).message).toMatch(/Refused a move from Ayşe/);
  });

  it('ignores malformed messages', async () => {
    const room = await openRoom(['a', 'b']);
    startGame(room);
    const { seq } = room.peers.b.view;

    for (const junk of [null, 42, 'hi', {}, { type: 'ACTION', from: 'a' }, { type: 'ACTION', from: 'a', seq: 2 }]) {
      expect(() => room.hub.deliver('b', junk)).not.toThrow();
    }
    expect(room.peers.b.view.seq).toBe(seq);
  });

  it('heals a peer whose state no longer matches, using the coordinator copy', async () => {
    const room = await openRoom(['a', 'b', 'c']);
    const { hub, peers } = room;
    startGame(room);
    const { seq } = peers.a.view;

    // A valid-looking move that only c receives, with a hash nobody else can reach.
    hub.deliver('c', { type: 'ACTION', from: 'a', seq: seq + 1, payload: roll(1, 1), hash: 'deadbeef' });
    expect(peers.c.view.syncing).toBe(true);
    hub.flush();

    expectInSync(peers);
    expect(peers.c.view.seq).toBe(seq);
  });

  it('asks for a snapshot when a missing move never arrives', async () => {
    vi.useFakeTimers();
    const room = await openRoom(['a', 'b', 'c'], { gapTimeoutMs: 1000 });
    const { hub, peers } = room;
    startGame(room);

    peers.a.sync.dispatch(roll(2, 3)); // seq 2: lost on the way to c
    hub.flush({ drop: (to, message) => to === 'c' && message.seq === 2 });
    peers.a.sync.dispatch(END); // seq 3: c has to hold it back
    hub.flush();
    expect(peers.c.view.seq).toBe(1);

    vi.advanceTimersByTime(1000);
    hub.flush();
    expectInSync(peers);
    expect(peers.c.view.seq).toBe(3);
  });

  it('refuses moves while catching up', async () => {
    const room = await openRoom(['a', 'b']);
    startGame(room);
    room.hub.deliver('b', { type: 'ACTION', from: 'a', seq: 2, payload: roll(1, 1), hash: 'deadbeef' });
    expect(room.peers.b.sync.dispatch(END).code).toBe('SYNCING');
  });
});

describe('review fixes', () => {
  it('announces a departure the coordinator missed while catching up', async () => {
    vi.useFakeTimers();
    const room = await openRoom(['a', 'b', 'c'], { gapTimeoutMs: 1000 });
    const { hub, peers } = room;
    startGame(room);
    peers.a.sync.dispatch(roll(2, 3));
    peers.a.sync.dispatch(END);
    hub.flush();

    // b's roll is lost on the way to a, so a (the coordinator) has a gap and goes to catch up.
    peers.b.sync.dispatch(roll(1, 2));
    hub.flush({ drop: (to, message) => to === 'a' && message.payload?.type === 'ROLL_DICE' });
    peers.b.sync.dispatch(END);
    hub.flush();
    vi.advanceTimersByTime(1000);
    expect(peers.a.view.syncing).toBe(true);

    peers.c.sync.leave(); // a cannot announce it yet
    hub.flush(); // a gets its snapshot, then announces

    const announcements = hub.sent.filter((m) => m.type === 'ACTION' && m.payload.type === 'PLAYER_LEFT');
    expect(announcements).toHaveLength(1);
    expect(announcements[0].from).toBe('a');
    expectInSync(peers, ['a', 'b']);
    expect(peers.b.view.state.players.find((p) => p.id === 'c').status).toBe('left');
  });

  it('picks a player as coordinator, not a late spectator with a smaller id', async () => {
    const room = await openRoom(['b', 'c']);
    const { hub, peers } = room;
    startGame(room, 'b');

    const late = createSync(hub.net('a')); // smallest id, but only watching
    peers.a = { sync: late, view: null, events: [] };
    late.onState((view) => (peers.a.view = view));
    await late.joinRoom('ROOM1', NAMES.a);
    hub.flush();

    peers.c.sync.leave();
    hub.flush();

    const announcements = hub.sent.filter((m) => m.type === 'ACTION' && m.payload.type === 'PLAYER_LEFT');
    expect(announcements.map((m) => m.from)).toEqual(['b']);
    expectInSync(peers, ['a', 'b']);
    expect(peers.a.view.state.phase).toBe('finished');
  });

  it('does not answer a snapshot request while it is catching up itself', async () => {
    const room = await openRoom(['a', 'b']);
    const { hub, peers } = room;
    startGame(room);

    const late = createSync(hub.net('c'));
    await late.joinRoom('ROOM1', NAMES.c); // asks a, and is catching up until a answers
    hub.deliver('c', { type: 'SNAPSHOT_REQUEST', from: 'b', seq: 0 });

    expect(hub.queue.some(({ message }) => message.from === 'c' && message.type === 'SNAPSHOT')).toBe(false);
  });

  it('asks another peer when a snapshot request goes unanswered', async () => {
    vi.useFakeTimers();
    const room = await openRoom(['a', 'b', 'c'], { gapTimeoutMs: 1000 });
    const { hub, peers } = room;
    startGame(room);
    const { seq } = peers.a.view;

    hub.deliver('c', { type: 'ACTION', from: 'a', seq: seq + 1, payload: roll(1, 1), hash: 'deadbeef' });
    hub.flush({ drop: (to, message) => to === 'c' && message.type === 'SNAPSHOT' }); // a's answer is lost
    expect(peers.c.view.syncing).toBe(true);

    vi.advanceTimersByTime(2000);
    hub.flush();
    expectInSync(peers);
    expect(peers.c.events.some((e) => /Ali did not answer/.test(e.message))).toBe(true);
  });

  it('refuses START_GAME from anyone but the room creator', async () => {
    const room = await openRoom(['a', 'b', 'c']);
    const { hub, peers } = room;
    const players = [{ id: 'c', name: 'Can' }, { id: 'a', name: 'Ali' }];

    expect(peers.c.sync.dispatch({ type: 'START_GAME', players }).code).toBe('NOT_HOST');
    hub.deliver('a', { type: 'ACTION', from: 'c', seq: 1, payload: { type: 'START_GAME', players }, hash: 'x' });

    expect(peers.a.view.state).toBeNull();
    expect(peers.a.events.at(-1).message).toMatch(/Only the room creator/);
  });
});

describe('joining and leaving', () => {
  it('sends the running game to a peer that joins late', async () => {
    const room = await openRoom(['a', 'b']);
    const { hub, peers } = room;
    startGame(room);
    peers.a.sync.dispatch(roll(2, 3));
    hub.flush();

    const late = createSync(hub.net('d'));
    peers.d = { sync: late, view: null, events: [] };
    late.onState((view) => (peers.d.view = view));
    await late.joinRoom('ROOM1', NAMES.d);
    hub.flush();

    expectInSync(peers);
    expect(peers.d.sync.dispatch(END).code).toBe('SPECTATOR');
  });

  it('announces a player who leaves exactly once, and the game goes on', async () => {
    const room = await openRoom(['a', 'b', 'c']);
    const { hub, peers } = room;
    startGame(room);

    peers.b.sync.leave();
    hub.flush();

    const announcements = hub.sent.filter((m) => m.type === 'ACTION' && m.payload.type === 'PLAYER_LEFT');
    expect(announcements).toHaveLength(1);
    expect(announcements[0].from).toBe('a'); // the coordinator
    expectInSync(peers, ['a', 'c']);
    expect(peers.c.view.state.players.find((p) => p.id === 'b').status).toBe('left');
  });

  it('ends the game when only one player is left', async () => {
    const room = await openRoom(['a', 'b']);
    startGame(room);
    room.peers.a.sync.leave(); // the coordinator itself leaves; b takes over
    room.hub.flush();

    expect(room.peers.b.view.state.phase).toBe('finished');
    expect(room.peers.b.view.state.winner).toBe('b');
  });
});
