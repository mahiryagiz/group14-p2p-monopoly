
import { Peer } from 'peerjs';

// P2P network (owner: Ulaç).

const ROOM_PREFIX = 'group14-monopoly-';
const CONNECTION_TIMEOUT = 15000;

function generateRoomCode() {
  const characters = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const values = crypto.getRandomValues(new Uint8Array(6));

  return Array.from(
    values,
    value => characters[value % characters.length]
  ).join('');
}

export function createNetwork() {
  let peer = null;

  const connections = new Map();
  const messageListeners = [];
  const joinListeners = [];
  const leaveListeners = [];

  function initializePeer(id) {
    return new Promise((resolve, reject) => {
      const instance = id ? new Peer(id) : new Peer();
      peer = instance;

      const timeout = setTimeout(() => {
        instance.destroy();
        if (peer === instance) peer = null;
        reject(new Error('Connection timed out.'));
      }, CONNECTION_TIMEOUT);

      instance.once('open', () => {
        clearTimeout(timeout);
        resolve(instance.id);
      });

      instance.on('error', error => {
        clearTimeout(timeout);

        if (!instance.open) {
          instance.destroy();
          if (peer === instance) peer = null;
          reject(error);
        }
      });
    });
  }

  async function createRoom(name) {
    if (typeof name !== 'string' ||
        !name.trim() ||
        name.trim().length > 16) {
      throw new Error('Enter a valid player name.');
    }

    if (peer) {
      throw new Error('A connection already exists.');
    }

    const code = generateRoomCode();

    await initializePeer(ROOM_PREFIX + code);

    return code;
  }

  async function joinRoom(code, name) {
    throw new Error('Joining rooms is not implemented yet.');
  }

  function send(peerId, message) {
    const connection = connections.get(peerId);

    if (connection?.open) {
      connection.send(message);
    }
  }

  function broadcast(message) {
    for (const id of connections.keys()) {
      send(id, message);
    }
  }

  function close() {
    for (const connection of connections.values()) {
      connection.close();
    }

    connections.clear();

    if (peer) {
      peer.destroy();
      peer = null;
    }
  }

  return {
    createRoom,
    joinRoom,
    send,
    broadcast,
    close,
    selfId: () => peer?.id ?? null,
    onMessage: callback => messageListeners.push(callback),
    onPeerJoin: callback => joinListeners.push(callback),
    onPeerLeave: callback => leaveListeners.push(callback),
  };
}
