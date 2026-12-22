// Switches between the screens and connects them to a sync object (online or local).

import { MAX_PLAYERS } from '../game/board.js';
import { createHomeView, createWaitingView } from './lobby-view.js';
import { createGameView } from './game-view.js';
import { toast } from './dom.js';

export function startApp({ root, createOnlineSync, createLocalSync }) {
  let sync = null;

  const show = (element) => root.replaceChildren(element);

  function goHome() {
    sync?.leave();
    sync = null;
    show(
      createHomeView({
        roomCode: decodeURIComponent(location.hash.slice(1)),
        onCreate: (name) => connect((online) => online.createRoom(name)),
        onJoin: (code, name) => connect((online) => online.joinRoom(code, name)),
        onLocal: (count) => {
          sync = createLocalSync(Array.from({ length: count }, (_, i) => `Player ${i + 1}`));
          play();
          start();
        },
      }),
    );
  }

  /** Each attempt gets a fresh network, so a failed one leaves nothing behind. */
  async function connect(enterRoom) {
    const online = createOnlineSync();
    sync = online;
    await enterRoom(online);
    play();
  }

  let lastView = null;

  function play() {
    const game = createGameView({ dispatch: (action) => sync.dispatch(action), onRestart: start, onLeave: goHome });
    const waiting = createWaitingView({ onStart: start, onLeave: goHome });
    const current = sync;
    current.onTraffic(game.showTraffic);
    current.onState((view) => {
      if (current !== sync) return; // a room we already left
      lastView = view;
      game.learnNames(view.peers); // messages are already logged in the waiting room
      const screen = view.state ? game : waiting;
      screen.update(view);
      if (!screen.element.isConnected) show(screen.element);
    });
  }

  function start() {
    const players = lastView.peers.slice(0, MAX_PLAYERS).map(({ id, name }) => ({ id, name }));
    const error = sync.dispatch({ type: 'START_GAME', players });
    if (error) toast(error.message);
  }

  window.addEventListener('pagehide', () => sync?.leave());
  goHome();
}
