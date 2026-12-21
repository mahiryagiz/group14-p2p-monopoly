// The game screen: board, dice, action buttons, players, event log and network panel.

import { BOARD } from '../game/board.js';
import { costFactor, currentPlayer, findPlayer, validateAction } from '../game/rules.js';
import { createBoardView } from './board-view.js';
import { h, toast } from './dom.js';

const LOG_LIMIT = 60;
const TRAFFIC_LIMIT = 30;
const PIPS = { 1: [5], 2: [1, 9], 3: [1, 5, 9], 4: [1, 3, 7, 9], 5: [1, 3, 5, 7, 9], 6: [1, 3, 4, 6, 7, 9] };

const rollDie = () => {
  // Rejection sampling keeps the six faces equally likely.
  const [byte] = crypto.getRandomValues(new Uint8Array(1));
  return byte < 252 ? (byte % 6) + 1 : rollDie();
};

export function createGameView({ dispatch, onRestart, onLeave }) {
  const turn = h('p', { class: 'turn', 'aria-live': 'polite' });
  const dice = h('div', { class: 'dice' });
  // The buttons stay clickable out of turn: the game logic refuses the move and says why.
  const roll = actionButton('Roll dice', () => ({ type: 'ROLL_DICE', d1: rollDie(), d2: rollDie() }));
  const buy = actionButton('Buy', () => ({ type: 'BUY' }));
  const end = actionButton('End turn', () => ({ type: 'END_TURN' }));
  const restart = h('button', { type: 'button', class: 'primary', onclick: onRestart }, 'New game');
  const actions = h('div', { class: 'actions' }, roll, buy, end, restart);
  const board = createBoardView([turn, dice, actions]);

  const round = h('p', { class: 'round' });
  const players = h('ul', { class: 'players' });
  const log = h('ol', { class: 'log', 'aria-live': 'polite' });
  const network = createNetworkPanel();

  const element = h(
    'section',
    { class: 'game' },
    board.element,
    h(
      'aside',
      {},
      h('div', { class: 'panel' }, h('h2', {}, 'Players'), players, round),
      h('div', { class: 'panel' }, h('h2', {}, 'Events'), log),
      network.element,
      h('button', { type: 'button', class: 'quiet', onclick: onLeave }, 'Leave game'),
    ),
  );

  function actionButton(label, createAction) {
    const onclick = () => {
      const error = dispatch(createAction());
      if (error) toast(error.message);
    };
    return h('button', { type: 'button', onclick }, label);
  }

  function update(view) {
    const { state, selfId, hostId, events, mode } = view;
    const finished = state.phase === 'finished';
    const current = currentPlayer(state);
    const mine = current.id === selfId;

    if (finished) turn.textContent = `${findPlayer(state, state.winner).name} wins!`;
    else if (mode === 'online' && mine) turn.textContent = 'Your turn';
    else turn.textContent = `${current.name}'s turn`;

    const faces = state.lastRoll ?? [];
    dice.replaceChildren(...faces.map(createDie));

    const square = BOARD[current.position];
    buy.textContent = square.price && state.hasRolled ? `Buy for ${square.price}` : 'Buy';
    for (const [button, action] of [
      [roll, { type: 'ROLL_DICE', d1: 1, d2: 1 }],
      [buy, { type: 'BUY' }],
      [end, { type: 'END_TURN' }],
    ]) {
      button.hidden = finished;
      button.classList.toggle('primary', validateAction(state, action, selfId) === null);
    }
    restart.hidden = !finished || selfId !== hostId;

    board.update(state);
    round.textContent = `Round ${state.round} · rent and tax ×${costFactor(state)}`;
    players.replaceChildren(...state.players.map((player, index) => playerRow(state, player, index, view)));
    for (const { type, message } of events) log.prepend(h('li', { class: `event-${type}` }, message));
    while (log.children.length > LOG_LIMIT) log.lastChild.remove();
    network.update(view);
  }

  return { element, update, learnNames: network.learnNames, showTraffic: network.showTraffic };
}

function createDie(value) {
  const pips = PIPS[value].map((cell) =>
    h('i', { style: { 'grid-area': `${Math.ceil(cell / 3)} / ${((cell - 1) % 3) + 1}` } }),
  );
  return h('div', { class: 'die', role: 'img', 'aria-label': `Die shows ${value}` }, pips);
}

function playerRow(state, player, index, { mode, selfId }) {
  const active = player.status === 'active';
  const isTurn = state.phase === 'playing' && currentPlayer(state) === player;
  const note = !active ? (player.status === 'left' ? 'left' : 'bankrupt') : mode === 'online' && player.id === selfId ? 'you' : '';
  return h(
    'li',
    { class: `player${isTurn ? ' is-turn' : ''}${active ? '' : ' is-out'}`, 'data-player': index },
    h('span', { class: 'player-dot' }, `${index + 1}`),
    h('span', { class: 'player-name' }, player.name, note && h('small', {}, ` ${note}`)),
    h('span', { class: 'player-money' }, player.money.toLocaleString('en')),
  );
}

/** Shows the P2P layer at work: who is connected, the shared seq and hash, and each message. */
function createNetworkPanel() {
  const summary = h('p', { class: 'sync-line' });
  const peerList = h('p', { class: 'status' });
  const traffic = h('ol', { class: 'traffic' });
  const element = h('div', { class: 'panel network' }, h('h2', {}, 'Peer-to-peer sync'), summary, peerList, traffic);
  const names = new Map(); // kept after a peer leaves, for its last messages

  function learnNames(peers) {
    for (const { id, name } of peers) names.set(id, name);
  }

  function update({ mode, seq, hash, peers, selfId, syncing }) {
    element.hidden = mode === 'local';
    summary.replaceChildren(
      h('span', {}, `seq ${seq}`),
      h('span', {}, `hash ${hash}`),
      h('span', { class: syncing ? 'is-syncing' : '' }, syncing ? 'syncing…' : 'in sync'),
    );
    const others = peers.filter((p) => p.id !== selfId).map((p) => p.name);
    peerList.textContent = others.length ? `Connected directly to ${others.join(', ')}` : 'No other peers connected';
  }

  function showTraffic({ direction, type, action, seq, peerId }) {
    const who = peerId ? (names.get(peerId) ?? 'peer') : 'everyone';
    const label = [direction === 'out' ? `→ ${who}` : `← ${who}`, type, action, seq && `#${seq}`].filter(Boolean).join(' ');
    traffic.prepend(h('li', { class: direction }, label));
    while (traffic.children.length > TRAFFIC_LIMIT) traffic.lastChild.remove();
  }

  return { element, update, learnNames, showTraffic };
}
