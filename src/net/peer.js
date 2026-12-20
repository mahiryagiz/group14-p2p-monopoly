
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
  let playerName = '';
  let hostId = null;
  let resolvePeerList = null;

  const connections = new Map();
  const knownPeers = new Map();

  const messageListeners = [];
  const joinListeners = [];
  const leaveListeners = [];

  function validateName(name) {
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      name.trim().length > 16
    ) {
      throw new Error('Enter a valid player name.');
    }

    return name.trim();
  }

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

      instance.on('connection', connection => {
        registerConnection(connection).catch(() => {
          connection.close();
        });
      });

      instance.on('error', error => {
        if (!instance.open) {
          clearTimeout(timeout);
          instance.destroy();

          if (peer === instance) peer = null;

          reject(error);
        }
      });
    });
  }

  function controlMessage(type, payload = {}) {
    return {
      type,
      from: peer.id,
      seq: 0,
      payload,
      hash: null,
    };
  }

  function registerConnection(connection) {
    return new Promise((resolve, reject) => {
      const id = connection.peer;

      if (connections.has(id)) {
        connection.close();
        reject(new Error('Duplicate connection.'));
        return;
      }

      connections.set(id, connection);

      const timeout = setTimeout(() => {
        connection.close();
        reject(new Error('Peer connection timed out.'));
      }, CONNECTION_TIMEOUT);

      function removeConnection() {
        clearTimeout(timeout);

        if (connections.get(id) !== connection) return;

        connections.delete(id);

        if (knownPeers.delete(id)) {
          leaveListeners.forEach(callback => callback(id));
        }
      }

      function opened() {
        connection.send(
          controlMessage('HELLO', { name: playerName })
        );
      }

      connection.on('data', message => {
        if (
          !message ||
          typeof message !== 'object' ||
          message.from !== id
        ) {
          return;
        }

        if (message.type === 'HELLO') {
          const name = message.payload?.name;

          if (
            typeof name !== 'string' ||
            !name.trim() ||
            name.length > 16
          ) {
            connection.close();
            reject(new Error('Invalid peer name.'));
            return;
          }

          if (!knownPeers.has(id)) {
            const player = { id, name };

            knownPeers.set(id, player);

            if (peer.id === hostId) {
              const ids = [...knownPeers.keys()]
                .filter(peerId => peerId !== id);

              connection.send(
                controlMessage('PEERS', { ids })
              );
            }

            joinListeners.forEach(
              callback => callback(player)
            );
          }

          clearTimeout(timeout);
          resolve(id);
          return;
        }

        if (!knownPeers.has(id)) return;

        if (message.type === 'LEAVE') {
          removeConnection();
          connection.close();
          return;
        }

        if (message.type === 'PEERS') {
          if (
            id === hostId &&
            Array.isArray(message.payload?.ids) &&
            resolvePeerList
          ) {
            const ids = [...new Set(message.payload.ids)]
              .filter(peerId =>
                typeof peerId === 'string' &&
                peerId !== peer.id &&
                peerId !== hostId
              );

            resolvePeerList(ids);
          }

          return;
        }

        messageListeners.forEach(
          callback => callback(message)
        );
      });

      connection.on('close', () => {
        removeConnection();
        reject(new Error('Peer connection closed.'));
      });

      connection.on('error', error => {
        removeConnection();
        connection.close();
        reject(error);
      });

      connection.on('open', opened);

      if (connection.open) opened();
    });
  }

  async function createRoom(name) {
    if (peer) {
      throw new Error('A connection already exists.');
    }

    playerName = validateName(name);

    const code = generateRoomCode();

    await initializePeer(ROOM_PREFIX + code);

    hostId = peer.id;

    return code;
  }

  async function joinRoom(code, name) {
    if (peer) {
      throw new Error('A connection already exists.');
    }

    playerName = validateName(name);
    code = String(code).trim().toUpperCase();

    if (!/^[A-Z2-9]{6}$/.test(code)) {
      throw new Error('Invalid room code.');
    }

    hostId = ROOM_PREFIX + code;

    let listTimeout;

    try {
      await initializePeer();

      const hostConnection = peer.connect(hostId, {
        reliable: true,
        serialization: 'json',
      });

      const peerListPromise = new Promise((resolve, reject) => {
        resolvePeerList = resolve;

        listTimeout = setTimeout(() => {
          reject(new Error('Peer list timed out.'));
        }, CONNECTION_TIMEOUT);
      });

      const [, ids] = await Promise.all([
        registerConnection(hostConnection),
        peerListPromise,
      ]);

      clearTimeout(listTimeout);
      resolvePeerList = null;

      await Promise.all(
        ids.map(id => {
          if (knownPeers.has(id)) {
            return Promise.resolve(id);
          }

          const connection = peer.connect(id, {
            reliable: true,
            serialization: 'json',
          });

          return registerConnection(connection);
        })
      );

      return { hostId, code };
    } catch (error) {
      close();
      throw error;
    } finally {
      clearTimeout(listTimeout);
      resolvePeerList = null;
    }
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
    if (peer?.open) {
      broadcast(controlMessage('LEAVE'));
    }

    const activeConnections = [...connections.values()];

    connections.clear();
    knownPeers.clear();

    for (const connection of activeConnections) {
      connection.close();
    }

    if (peer) {
      peer.destroy();
      peer = null;
    }

    hostId = null;
    playerName = '';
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
