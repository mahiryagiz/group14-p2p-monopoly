// The first screen (create or join a room, or play on one device) and the waiting room.

import { MAX_PLAYERS, MIN_PLAYERS } from '../game/board.js';
import { MAX_NAME_LENGTH } from '../game/rules.js';
import { h, toast } from './dom.js';

export function createHomeView({ roomCode, onCreate, onJoin, onLocal }) {
  const name = h('input', { id: 'name', maxlength: MAX_NAME_LENGTH, autocomplete: 'nickname', placeholder: 'e.g. Ayşe' });
  const code = h('input', { id: 'code', class: 'code-input', maxlength: 8, autocomplete: 'off', placeholder: 'ABCDEF' });
  const count = h(
    'select',
    { id: 'count' },
    range(MIN_PLAYERS, MAX_PLAYERS).map((n) => h('option', { value: n }, `${n} players`)),
  );
  const createButton = h('button', { type: 'button', class: roomCode ? '' : 'primary' }, 'Create a room');
  const joinButton = h('button', { type: 'submit', class: roomCode ? 'primary' : '' }, 'Join room');
  const status = h('p', { class: 'status', 'aria-live': 'polite' });
  code.value = roomCode;

  /** Runs a connection attempt with the buttons locked and the status line filled in. */
  async function connect(message, attempt) {
    const playerName = name.value.trim();
    if (!playerName) {
      toast('Enter your name first.');
      name.focus();
      return;
    }
    createButton.disabled = joinButton.disabled = true;
    status.textContent = message;
    try {
      await attempt(playerName);
    } catch (error) {
      toast(error.message);
    } finally {
      createButton.disabled = joinButton.disabled = false;
      status.textContent = '';
    }
  }

  createButton.addEventListener('click', () => connect('Creating a room…', onCreate));
  const join = (event) => {
    event.preventDefault();
    connect('Connecting to the players…', (playerName) => onJoin(code.value, playerName));
  };

  return h(
    'section',
    { class: 'home' },
    h('h1', {}, 'P2P Monopoly'),
    h('p', { class: 'lead' }, 'Two to four browsers, connected directly to each other. No game server.'),
    h(
      'div',
      { class: 'panel' },
      h('label', { for: 'name' }, 'Your name'),
      name,
      createButton,
      h('form', { class: 'join', onsubmit: join }, h('label', { for: 'code' }, 'Room code'), h('div', { class: 'row' }, code, joinButton)),
      status,
    ),
    h(
      'div',
      { class: 'panel local' },
      h('label', { for: 'count' }, 'Or share one screen, offline'),
      h('div', { class: 'row' }, count, h('button', { type: 'button', onclick: () => onLocal(Number(count.value)) }, 'Play on this device')),
    ),
  );
}

export function createWaitingView({ onStart, onLeave }) {
  const code = h('output', { class: 'room-code' });
  const list = h('ol', { class: 'waiting-list' });
  const hint = h('p', { class: 'status', 'aria-live': 'polite' });
  const start = h('button', { type: 'button', class: 'primary', onclick: onStart }, 'Start game');
  const copy = h('button', { type: 'button', onclick: copyLink }, 'Copy invite link');

  async function copyLink() {
    const link = new URL(location.href);
    link.hash = code.value;
    try {
      await navigator.clipboard.writeText(link.href);
      toast('Invite link copied.');
    } catch {
      toast(`Share this code: ${code.value}`);
    }
  }

  const element = h(
    'section',
    { class: 'home' },
    h('h1', {}, 'Waiting room'),
    h('div', { class: 'panel' }, h('p', {}, 'Room code'), code, copy, h('h2', {}, 'Players'), list, start, hint),
    h('button', { type: 'button', class: 'quiet', onclick: onLeave }, 'Leave room'),
  );

  function update({ roomCode, peers, selfId, hostId }) {
    code.value = roomCode;
    list.replaceChildren(
      ...peers.map((p) => h('li', {}, p.name, h('small', {}, [p.id === selfId && ' you', p.id === hostId && ' room creator'].filter(Boolean).join(' ·')))),
    );
    const isHost = selfId === hostId;
    const hostHere = peers.some((p) => p.id === hostId);
    start.hidden = !isHost;
    if (!hostHere) hint.textContent = 'The room creator left. Leave and create a new room.';
    else if (!isHost) hint.textContent = 'Waiting for the room creator to start.';
    else if (peers.length < MIN_PLAYERS) hint.textContent = 'Share the code. You need at least one more player.';
    else if (peers.length > MAX_PLAYERS) hint.textContent = `The first ${MAX_PLAYERS} play; the others watch.`;
    else hint.textContent = '';
  }

  return { element, update };
}

const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
