// The 2D board: 16 squares around a 5×5 grid, with tokens that walk square by square.

import { BOARD } from '../game/board.js';
import { rentFor, taxFor } from '../game/rules.js';
import { h } from './dom.js';

const SIDE = 5;
const STEP_MS = 140;
const ICONS = { go: '➜', tax: '₺', jail: '▦', parking: 'P', rest: '☕' };
// Tokens sharing a square stand side by side below its text (fractions of a square).
const TOKEN_X = [0.14, 0.38, 0.62, 0.86];
const TOKEN_Y = 0.69;

/** Grid cell of a board position; GO is bottom right and play runs clockwise. */
function cellOf(position) {
  const last = SIDE - 1;
  const side = Math.floor(position / last);
  const step = position % last;
  return [
    { row: last, column: last - step },
    { row: last - step, column: 0 },
    { row: 0, column: step },
    { row: step, column: last },
  ][side];
}

export function createBoardView(center) {
  const squares = BOARD.map(createSquare);
  const tokenLayer = h('div', { class: 'token-layer' });
  const element = h('div', { class: 'board' }, squares.map((s) => s.element), h('div', { class: 'board-center' }, center), tokenLayer);
  let tokens = [];

  function update(state) {
    squares.forEach((square, position) => square.update(state, position));
    if (tokens.map((t) => t.id).join() !== state.players.map((p) => p.id).join()) {
      tokens.forEach((token) => token.stop());
      tokens = state.players.map(createToken);
      tokenLayer.replaceChildren(...tokens.map((t) => t.element));
    }
    state.players.forEach((player, index) => tokens[index].update(player));
  }

  return { element, update };
}

function createSquare(square, position) {
  const { row, column } = cellOf(position);
  const detail = h('span', { class: 'square-detail' });
  const owner = h('span', { class: 'square-owner' });
  const element = h(
    'div',
    {
      class: `square square-${square.type}`,
      'data-group': square.group,
      style: { 'grid-row': row + 1, 'grid-column': column + 1 },
    },
    square.group ? h('span', { class: 'square-band' }) : h('span', { class: 'square-icon', 'aria-hidden': 'true' }, ICONS[square.type]),
    h('span', { class: 'square-name' }, square.name),
    detail,
    owner,
  );

  function update(state) {
    const ownerIndex = state.players.findIndex((p) => p.id === state.owners[position]);
    const owned = ownerIndex !== -1;
    element.classList.toggle('is-owned', owned);
    if (owned) element.dataset.player = ownerIndex;
    else delete element.dataset.player;
    owner.textContent = owned ? state.players[ownerIndex].name : '';
    if (square.type === 'property') {
      detail.textContent = owned ? `Rent ${rentFor(state, position)}` : `${square.price}`;
      element.title = `${square.name}: price ${square.price}, rent ${rentFor(state, position)}`;
    } else if (square.type === 'tax') {
      detail.textContent = `Pay ${taxFor(state, position)}`;
    } else if (square.type === 'go') {
      detail.textContent = '+200';
    } else if (square.type === 'jail') {
      detail.textContent = 'Just visiting';
    }
  }

  return { element, update };
}

function createToken(player, index) {
  const element = h('div', { class: 'token', 'data-player': index, title: player.name }, `${index + 1}`);
  let shown = player.position;
  let target = player.position;
  let timer = null;

  function place() {
    const { row, column } = cellOf(shown);
    const size = 100 / SIDE;
    element.style.left = `${(column + TOKEN_X[index]) * size}%`;
    element.style.top = `${(row + TOKEN_Y) * size}%`;
  }

  function step() {
    if (shown === target) {
      stop();
      return;
    }
    shown = (shown + 1) % BOARD.length;
    place();
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  function update({ position, status }) {
    target = position;
    element.hidden = status !== 'active';
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (still) {
      shown = target;
      place();
    } else if (shown !== target && !timer) {
      timer = setInterval(step, STEP_MS);
    }
  }

  place();
  return { id: player.id, element, update, stop };
}
