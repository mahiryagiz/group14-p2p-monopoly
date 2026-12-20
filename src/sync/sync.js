// State sync (owner: Eren). Stub: same interface as local.js, plus rooms.

export function createSync(net) {
  return {
    createRoom: (name) => net.createRoom(name),
    joinRoom: (code, name) => net.joinRoom(code, name),
    dispatch: (action) => ({ code: 'NOT_BUILT', message: 'State sync is not built yet.' }),
    onState(callback) {}, // see view() in local.js for the shape
    onTraffic(callback) {}, // ({ direction, type, action, seq, peerId })
    leave: () => net.close(),
  };
}
