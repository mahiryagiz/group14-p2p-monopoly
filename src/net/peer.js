// P2P network (owner: Ulaş). Stub: the interface is agreed, the PeerJS code is still to come.

const notBuilt = async () => {
  throw new Error('Online play is not built yet. Use "Play on this device".');
};

export function createNetwork() {
  return {
    createRoom: notBuilt, // (name) -> room code
    joinRoom: notBuilt, // (code, name) -> { hostId, code } once connected to everyone
    send(peerId, message) {},
    broadcast(message) {},
    close() {},
    selfId: () => null,
    onMessage(callback) {}, // (message)
    onPeerJoin(callback) {}, // ({ id, name })
    onPeerLeave(callback) {}, // (id)
  };
}
