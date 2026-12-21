import { Peer } from "peerjs";

// P2P network (owner: Ulaç).

const ROOM_PREFIX = "group14-monopoly-";
const CONNECTION_TIMEOUT = 15000;
const HEARTBEAT_INTERVAL = 5000;
const HEARTBEAT_TIMEOUT = 30000;

function generateRoomCode() {
  const characters = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const values = crypto.getRandomValues(new Uint8Array(6));

  return Array.from(
    values,
    (value) => characters[value % characters.length],
  ).join("");
}

export function createNetwork() {
  let peer = null;
  let playerName = "";
  let hostId = null;
  let resolvePeerList = null;
  let rejectRoomJoin = null;
  let heartbeatTimer = null;

  const connections = new Map();
  const knownPeers = new Map();
  const lastSeen = new Map();

  const messageListeners = [];
  const joinListeners = [];
  const leaveListeners = [];

  function validateName(name) {
    if (typeof name !== "string" || !name.trim() || name.trim().length > 16) {
      throw new Error("Enter a valid player name.");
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
        reject(new Error("Connection timed out."));
      }, CONNECTION_TIMEOUT);

      instance.once("open", () => {
        clearTimeout(timeout);
        resolve(instance.id);
      });

      instance.on("connection", (connection) => {
        registerConnection(connection).catch(() => {
          connection.close();
        });
      });

      instance.on("error", (error) => {
        if (peer !== instance) return;

        if (!instance.open) {
          clearTimeout(timeout);
          instance.destroy();

          if (peer === instance) peer = null;

          reject(error);
          return;
        }

        if (error.type === "peer-unavailable" && rejectRoomJoin) {
          rejectRoomJoin(error);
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

  function removePeer(id, connection) {
    if (connections.get(id) !== connection) return;

    connections.delete(id);
    lastSeen.delete(id);

    if (knownPeers.delete(id)) {
      leaveListeners.forEach((callback) => callback(id));
    }
  }

  function startHeartbeat() {
    if (heartbeatTimer !== null) return;

    let previousTick = Date.now();

    heartbeatTimer = setInterval(() => {
      if (!peer || peer.destroyed) return;

      const now = Date.now();

      // Avoid false disconnects after local timer suspension.
      if (now - previousTick > HEARTBEAT_INTERVAL * 3) {
        for (const id of knownPeers.keys()) {
          lastSeen.set(id, now);
        }
      }

      previousTick = now;

      for (const [id, connection] of connections) {
        if (!knownPeers.has(id)) continue;

        const lastActivity = lastSeen.get(id) ?? now;

        if (now - lastActivity >= HEARTBEAT_TIMEOUT) {
          removePeer(id, connection);
          connection.close();
          continue;
        }

        if (connection.open) {
          try {
            connection.send(controlMessage("PING"));
          } catch {
            removePeer(id, connection);
            connection.close();
          }
        }
      }
    }, HEARTBEAT_INTERVAL);
  }

  function stopHeartbeat() {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }

    lastSeen.clear();
  }

  function registerConnection(connection) {
    return new Promise((resolve, reject) => {
      const id = connection.peer;

      if (connections.has(id)) {
        connection.close();
        reject(new Error("Duplicate connection."));
        return;
      }

      connections.set(id, connection);

      const timeout = setTimeout(() => {
        removeConnection();
        connection.close();
        reject(new Error("Peer connection timed out."));
      }, CONNECTION_TIMEOUT);

      function removeConnection() {
        clearTimeout(timeout);
        removePeer(id, connection);
      }

      function opened() {
        connection.send(controlMessage("HELLO", { name: playerName }));
      }

      connection.on("data", (message) => {
        if (
          connections.get(id) !== connection ||
          !message ||
          typeof message !== "object" ||
          message.from !== id
        ) {
          return;
        }

        if (message.type === "HELLO") {
          const name = message.payload?.name;

          if (typeof name !== "string" || !name.trim() || name.length > 16) {
            removeConnection();
            connection.close();
            reject(new Error("Invalid peer name."));
            return;
          }

          lastSeen.set(id, Date.now());

          if (!knownPeers.has(id)) {
            const player = { id, name };

            knownPeers.set(id, player);

            if (peer.id === hostId) {
              const ids = [...knownPeers.keys()].filter(
                (peerId) => peerId !== id,
              );

              connection.send(controlMessage("PEERS", { ids }));
            }

            joinListeners.forEach((callback) => callback(player));
          }

          clearTimeout(timeout);
          resolve(id);
          return;
        }

        if (!knownPeers.has(id)) return;

        lastSeen.set(id, Date.now());

        // Heartbeat messages remain in the network layer.
        if (message.type === "PING") {
          if (connection.open) {
            connection.send(controlMessage("PONG"));
          }
          return;
        }

        if (message.type === "PONG") {
          return;
        }

        if (message.type === "LEAVE") {
          removeConnection();
          connection.close();
          return;
        }

        if (message.type === "PEERS") {
          if (
            id === hostId &&
            Array.isArray(message.payload?.ids) &&
            resolvePeerList
          ) {
            const ids = [...new Set(message.payload.ids)].filter(
              (peerId) =>
                typeof peerId === "string" &&
                peerId !== peer.id &&
                peerId !== hostId,
            );

            resolvePeerList(ids);
          }

          return;
        }

        messageListeners.forEach((callback) => callback(message));
      });

      connection.on("close", () => {
        removeConnection();
        reject(new Error("Peer connection closed."));
      });

      connection.on("error", (error) => {
        removeConnection();
        connection.close();
        reject(error);
      });

      connection.on("open", opened);

      if (connection.open) opened();
    });
  }

  async function createRoom(name) {
    if (peer) {
      throw new Error("A connection already exists.");
    }

    playerName = validateName(name);

    const code = generateRoomCode();

    await initializePeer(ROOM_PREFIX + code);

    hostId = peer.id;

    startHeartbeat();

    return code;
  }

  async function joinRoom(code, name) {
    if (peer) {
      throw new Error("A connection already exists.");
    }

    playerName = validateName(name);
    code = String(code).trim().toUpperCase();

    if (!/^[A-Z2-9]{6}$/.test(code)) {
      throw new Error("Invalid room code.");
    }

    hostId = ROOM_PREFIX + code;

    let listTimeout;

    try {
      await initializePeer();

      const peerListPromise = new Promise((resolve, reject) => {
        resolvePeerList = resolve;

        rejectRoomJoin = () => {
          reject(new Error(`Room ${code} was not found.`));
        };

        listTimeout = setTimeout(() => {
          reject(new Error("Peer list timed out."));
        }, CONNECTION_TIMEOUT);
      });

      const hostConnection = peer.connect(hostId, {
        reliable: true,
        serialization: "json",
      });

      const [, ids] = await Promise.all([
        registerConnection(hostConnection),
        peerListPromise,
      ]);

      clearTimeout(listTimeout);
      resolvePeerList = null;
      rejectRoomJoin = null;

      await Promise.all(
        ids.map((id) => {
          if (knownPeers.has(id)) {
            return Promise.resolve(id);
          }

          const connection = peer.connect(id, {
            reliable: true,
            serialization: "json",
          });

          return registerConnection(connection);
        }),
      );

      startHeartbeat();

      return { hostId, code };
    } catch (error) {
      close();
      throw error;
    } finally {
      clearTimeout(listTimeout);
      resolvePeerList = null;
      rejectRoomJoin = null;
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
    stopHeartbeat();

    if (peer?.open) {
      broadcast(controlMessage("LEAVE"));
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
    playerName = "";
    resolvePeerList = null;
    rejectRoomJoin = null;
  }

  return {
    createRoom,
    joinRoom,
    send,
    broadcast,
    close,
    selfId: () => peer?.id ?? null,
    onMessage: (callback) => messageListeners.push(callback),
    onPeerJoin: (callback) => joinListeners.push(callback),
    onPeerLeave: (callback) => leaveListeners.push(callback),
  };
}
