// Single-tab stand-in for the P2P sync layer: same interface, no network.
// All players share one screen, so a move always comes from whoever's turn it is.

import { applyAction, currentPlayer, validateAction } from '../game/rules.js';

export function createLocalSync(names) {
  const peers = names.map((name, index) => ({ id: `local-${index + 1}`, name }));
  const hostId = peers[0].id;
  const listeners = [];
  let state = null;
  let seq = 0;

  const actor = () => (state?.phase === 'playing' ? currentPlayer(state).id : hostId);

  const view = (events = []) => ({
    mode: 'local',
    state,
    seq,
    hash: null,
    events,
    peers,
    selfId: actor(),
    hostId,
    roomCode: null,
    syncing: false,
  });

  function dispatch(action) {
    const error = validateAction(state, action, actor());
    if (error) return error;
    const result = applyAction(state, action);
    state = result.state;
    seq += 1;
    listeners.forEach((callback) => callback(view(result.events)));
    return null;
  }

  function onState(callback) {
    listeners.push(callback);
    callback(view());
  }

  return { dispatch, onState, onTraffic: () => {}, leave: () => {} };
}
