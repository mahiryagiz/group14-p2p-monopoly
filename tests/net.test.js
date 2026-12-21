import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
} from 'vitest';

import { createNetwork } from '../src/net/peer.js';

const mock = vi.hoisted(() => ({
  peers: new Map(),
  nextId: 0,
  blocked: new Set(),
}));

vi.mock('peerjs', () => {
  class Emitter {
    constructor() {
      this.listeners = new Map();
    }

    on(event, callback) {
      if (!this.listeners.has(event)) {
        this.listeners.set(event, []);
      }

      this.listeners.get(event).push(callback);
      return this;
    }

    once(event, callback) {
      const wrapper = (...args) => {
        const callbacks = this.listeners.get(event);

        this.listeners.set(
          event,
          callbacks.filter(item => item !== wrapper)
        );

        callback(...args);
      };

      return this.on(event, wrapper);
    }

    emit(event, ...args) {
      const callbacks = [
        ...(this.listeners.get(event) ?? []),
      ];

      callbacks.forEach(callback => callback(...args));
    }
  }

  class MockConnection extends Emitter {
    constructor(owner, remote) {
      super();

      this.owner = owner;
      this.peer = remote;
      this.open = false;
      this.closed = false;
      this.other = null;
    }

    send(message) {
      if (!this.open) return;

      if (
        mock.blocked.has(this.owner) ||
        mock.blocked.has(this.peer)
      ) {
        return;
      }

      const data = structuredClone(message);

      Promise.resolve().then(() => {
        if (this.other?.open) {
          this.other.emit('data', data);
        }
      });
    }

    close() {
      if (this.closed) return;

      this.closed = true;
      this.open = false;
      this.emit('close');

      if (this.other && !this.other.closed) {
        this.other.closed = true;
        this.other.open = false;
        this.other.emit('close');
      }
    }
  }

  class Peer extends Emitter {
    constructor(id) {
      super();

      this.id = id ?? `peer-${++mock.nextId}`;
      this.open = false;
      this.destroyed = false;
      this.connections = [];

      mock.peers.set(this.id, this);

      Promise.resolve().then(() => {
        if (this.destroyed) return;

        this.open = true;
        this.emit('open', this.id);
      });
    }

    connect(id) {
      const outgoing = new MockConnection(this.id, id);

      this.connections.push(outgoing);

      Promise.resolve().then(() => {
        const remote = mock.peers.get(id);

        if (!remote || remote.destroyed) {
  if (!mock.blocked.has(id)) {
    this.emit(
      'error',
      Object.assign(
        new Error(`Could not connect to peer ${id}`),
        { type: 'peer-unavailable' }
      )
    );
  }

  return;
}
        if (outgoing.closed) return;

        const incoming = new MockConnection(
          id,
          this.id
        );

        outgoing.other = incoming;
        incoming.other = outgoing;

        remote.connections.push(incoming);

        remote.emit('connection', incoming);

        outgoing.open = true;
        incoming.open = true;

        outgoing.emit('open');
        incoming.emit('open');
      });

      return outgoing;
    }

    destroy() {
      if (this.destroyed) return;

      this.destroyed = true;
      this.open = false;

      for (const connection of this.connections) {
        connection.close();
      }

      mock.peers.delete(this.id);
    }
  }

  return { Peer };
});

describe('P2P network', () => {
  let networks;

  function makeNetwork() {
    const network = createNetwork();
    networks.push(network);
    return network;
  }

  function message(network, text = 'Hello') {
    return {
      type: 'TEST',
      from: network.selfId(),
      seq: 0,
      payload: { text },
      hash: null,
    };
  }

  async function flushMessages() {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
  }

  beforeEach(() => {
    vi.useFakeTimers();

    networks = [];
    mock.peers.clear();
    mock.blocked.clear();
    mock.nextId = 0;
  });

  afterEach(() => {
    for (const network of networks) {
      network.close();
    }

    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('creates a room with a valid six-character code', async () => {
    const host = makeNetwork();

    const code = await host.createRoom('Ulac');

    expect(code).toMatch(
      /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/
    );

    expect(host.selfId()).toBe(
      `group14-monopoly-${code}`
    );
  });

  it('rejects an empty player name', async () => {
    const host = makeNetwork();

    await expect(
      host.createRoom('   ')
    ).rejects.toThrow('Enter a valid player name.');

    expect(host.selfId()).toBeNull();
  });

  it('rejects a player name longer than 16 characters', async () => {
    const host = makeNetwork();

    await expect(
      host.createRoom('A'.repeat(17))
    ).rejects.toThrow('Enter a valid player name.');
  });

  it('rejects an invalid room code', async () => {
    const guest = makeNetwork();

    await expect(
      guest.joinRoom('ABC', 'Eren')
    ).rejects.toThrow('Invalid room code.');

    expect(guest.selfId()).toBeNull();
  });

  it('rejects creating a second room on the same network', async () => {
    const host = makeNetwork();

    await host.createRoom('Ulac');

    await expect(
      host.createRoom('Ulac')
    ).rejects.toThrow('A connection already exists.');
  });

  it('joins a room and discovers the host', async () => {
    const host = makeNetwork();
    const guest = makeNetwork();

    const hostJoined = vi.fn();
    const guestJoined = vi.fn();

    host.onPeerJoin(hostJoined);
    guest.onPeerJoin(guestJoined);

    const code = await host.createRoom('Ulac');

    const result = await guest.joinRoom(
      code,
      'Eren'
    );

    expect(result).toEqual({
      hostId: host.selfId(),
      code,
    });

    expect(hostJoined).toHaveBeenCalledWith({
      id: guest.selfId(),
      name: 'Eren',
    });

    expect(guestJoined).toHaveBeenCalledWith({
      id: host.selfId(),
      name: 'Ulac',
    });
  });

  it('creates a full mesh between four players', async () => {
    const players = Array.from(
      { length: 4 },
      () => makeNetwork()
    );

    const listeners = players.map(player => {
      const listener = vi.fn();
      player.onPeerJoin(listener);
      return listener;
    });

    const code = await players[0].createRoom('Ulac');

    await players[1].joinRoom(code, 'Eren');
    await players[2].joinRoom(code, 'Mahir');
    await players[3].joinRoom(code, 'Player4');

    for (let i = 0; i < players.length; i++) {
      expect(listeners[i]).toHaveBeenCalledTimes(3);

      const discovered = listeners[i].mock.calls
        .map(([player]) => player.id)
        .sort();

      const expected = players
        .filter((_, index) => index !== i)
        .map(player => player.selfId())
        .sort();

      expect(discovered).toEqual(expected);
    }
  });

  it('sends a direct message between two guests', async () => {
    const host = makeNetwork();
    const eren = makeNetwork();
    const mahir = makeNetwork();

    const hostReceived = vi.fn();
    const mahirReceived = vi.fn();

    host.onMessage(hostReceived);
    mahir.onMessage(mahirReceived);

    const code = await host.createRoom('Ulac');

    await eren.joinRoom(code, 'Eren');
    await mahir.joinRoom(code, 'Mahir');

    const data = message(eren, 'Direct message');

    eren.send(mahir.selfId(), data);

    await flushMessages();

    expect(mahirReceived).toHaveBeenCalledWith(data);
    expect(hostReceived).not.toHaveBeenCalled();
  });

  it('broadcasts a message to all connected peers', async () => {
    const host = makeNetwork();
    const eren = makeNetwork();
    const mahir = makeNetwork();

    const hostReceived = vi.fn();
    const erenReceived = vi.fn();
    const mahirReceived = vi.fn();

    host.onMessage(hostReceived);
    eren.onMessage(erenReceived);
    mahir.onMessage(mahirReceived);

    const code = await host.createRoom('Ulac');

    await eren.joinRoom(code, 'Eren');
    await mahir.joinRoom(code, 'Mahir');

    const data = message(mahir, 'Hello everyone');

    mahir.broadcast(data);

    await flushMessages();

    expect(hostReceived).toHaveBeenCalledWith(data);
    expect(erenReceived).toHaveBeenCalledWith(data);
    expect(mahirReceived).not.toHaveBeenCalled();
  });

  it('notifies remaining peers when a player leaves', async () => {
    const host = makeNetwork();
    const eren = makeNetwork();
    const mahir = makeNetwork();

    const hostLeft = vi.fn();
    const erenLeft = vi.fn();

    host.onPeerLeave(hostLeft);
    eren.onPeerLeave(erenLeft);

    const code = await host.createRoom('Ulac');

    await eren.joinRoom(code, 'Eren');
    await mahir.joinRoom(code, 'Mahir');

    const departedId = mahir.selfId();

    mahir.close();

    await flushMessages();

    expect(hostLeft).toHaveBeenCalledTimes(1);
    expect(hostLeft).toHaveBeenCalledWith(departedId);

    expect(erenLeft).toHaveBeenCalledTimes(1);
    expect(erenLeft).toHaveBeenCalledWith(departedId);
  });

  it('continues messaging after a player leaves', async () => {
    const host = makeNetwork();
    const eren = makeNetwork();
    const mahir = makeNetwork();

    const received = vi.fn();

    host.onMessage(received);

    const code = await host.createRoom('Ulac');

    await eren.joinRoom(code, 'Eren');
    await mahir.joinRoom(code, 'Mahir');

    mahir.close();

    const data = message(eren, 'Still connected');

    eren.broadcast(data);

    await flushMessages();

    expect(received).toHaveBeenCalledWith(data);
  });

  it('keeps healthy peers connected through heartbeats', async () => {
    const host = makeNetwork();
    const guest = makeNetwork();

    const left = vi.fn();
    const received = vi.fn();

    host.onPeerLeave(left);
    host.onMessage(received);

    const code = await host.createRoom('Ulac');

    await guest.joinRoom(code, 'Eren');

    await vi.advanceTimersByTimeAsync(60000);

    expect(left).not.toHaveBeenCalled();

    // PING and PONG stay inside the network layer.
    expect(received).not.toHaveBeenCalled();

    const data = message(guest);

    guest.broadcast(data);

    await flushMessages();

    expect(received).toHaveBeenCalledWith(data);
  });

  it('detects an unresponsive peer after heartbeat timeout', async () => {
    const host = makeNetwork();
    const guest = makeNetwork();

    const left = vi.fn();

    host.onPeerLeave(left);

    const code = await host.createRoom('Ulac');

    await guest.joinRoom(code, 'Eren');

    const guestId = guest.selfId();

    mock.blocked.add(guestId);

    await vi.advanceTimersByTimeAsync(25000);

    expect(left).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10000);

    expect(left).toHaveBeenCalledTimes(1);
    expect(left).toHaveBeenCalledWith(guestId);
  });

 it('times out when the connection server does not respond', async () => {
  const guest = makeNetwork();

  mock.blocked.add('group14-monopoly-ZZZZZZ');

    const attempt = guest.joinRoom(
      'ZZZZZZ',
      'Eren'
    );

    const assertion = expect(attempt).rejects.toThrow(
      /timed out/i
    );

    await vi.advanceTimersByTimeAsync(16000);

    await assertion;

    expect(guest.selfId()).toBeNull();
  });

it('rejects a nonexistent room without waiting for timeout', async () => {
  const guest = makeNetwork();
  const startedAt = Date.now();

  await expect(
    guest.joinRoom('ABCDEF', 'Eren')
  ).rejects.toThrow('Room ABCDEF was not found.');

  expect(Date.now() - startedAt).toBe(0);
  expect(guest.selfId()).toBeNull();
  expect(mock.peers.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});

  it('can create and join a room after a failed join attempt', async () => {
    const host = makeNetwork();
    const guest = makeNetwork();

    await expect(
      host.joinRoom('ABCDEF', 'Ulac')
    ).rejects.toThrow('Room ABCDEF was not found.');

    expect(host.selfId()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);

    const code = await host.createRoom('Ulac');

    const result = await guest.joinRoom(code, 'Eren');

    expect(result).toEqual({
      hostId: host.selfId(),
      code,
    });
  });

  it('cleans up the peer and heartbeat timer on close', async () => {
    const host = makeNetwork();

    await host.createRoom('Ulac');

    const id = host.selfId();

    expect(mock.peers.has(id)).toBe(true);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    host.close();

    expect(host.selfId()).toBeNull();
    expect(mock.peers.has(id)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});