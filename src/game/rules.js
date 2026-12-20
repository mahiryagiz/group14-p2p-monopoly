// Game logic: pure functions with no DOM, network, clock or randomness.
// Every peer runs the same code on the same actions, so every peer reaches the same state.

import {
  BOARD,
  GO_BONUS,
  INFLATION_ROUNDS,
  INFLATION_STEP,
  MAX_PLAYERS,
  MIN_PLAYERS,
  START_MONEY,
  groupPositions,
} from './board.js';

export const MAX_NAME_LENGTH = 16;

const error = (code, message) => ({ code, message });
const event = (type, message) => ({ type, message });

/** @param {{id: string, name: string}[]} players in turn order */
export function createInitialState(players) {
  return {
    phase: 'playing', // 'playing' | 'finished'
    players: players.map(({ id, name }) => ({
      id,
      name,
      money: START_MONEY,
      position: 0,
      status: 'active', // 'active' | 'bankrupt' | 'left'
    })),
    owners: {}, // board position -> player id
    turn: 0, // index into players
    round: 1, // grows each time the turn wraps around the table
    hasRolled: false,
    lastRoll: null,
    winner: null,
  };
}

export const currentPlayer = (state) => state.players[state.turn];
export const findPlayer = (state, id) => state.players.find((player) => player.id === id);

/** How much rent and tax are multiplied by in the current round. */
export function costFactor(state) {
  return 1 + INFLATION_STEP * Math.floor((state.round - 1) / INFLATION_ROUNDS);
}

export const taxFor = (state, position) => Math.round(BOARD[position].amount * costFactor(state));

/** Rent for a property: doubled when its owner holds the whole colour group. */
export function rentFor(state, position) {
  const { rent, group } = BOARD[position];
  const owner = state.owners[position];
  const ownsGroup = owner && groupPositions(group).every((p) => state.owners[p] === owner);
  return Math.round((ownsGroup ? rent * 2 : rent) * costFactor(state));
}

/** Returns null when `from` may perform the action now, otherwise { code, message }. */
export function validateAction(state, action, from) {
  if (!action || typeof action !== 'object') return error('BAD_ACTION', 'Malformed action.');
  if (action.type === 'START_GAME') return validateStart(state, action, from);
  if (!state) return error('NOT_STARTED', 'The game has not started yet.');
  if (state.phase === 'finished') return error('GAME_OVER', 'The game is over.');

  if (action.type === 'PLAYER_LEFT') {
    const isActive = findPlayer(state, action.id)?.status === 'active';
    return isActive ? null : error('UNKNOWN_PLAYER', 'That player is not in the game.');
  }

  const player = findPlayer(state, from);
  if (!player) return error('SPECTATOR', 'You are watching this game, not playing it.');
  if (player !== currentPlayer(state)) {
    return error('NOT_YOUR_TURN', `It is ${currentPlayer(state).name}'s turn.`);
  }

  switch (action.type) {
    case 'ROLL_DICE':
      if (state.hasRolled) return error('ALREADY_ROLLED', 'You have already rolled this turn.');
      if (![action.d1, action.d2].every(isDie)) return error('BAD_DICE', 'Dice must be 1 to 6.');
      return null;
    case 'BUY':
      return validateBuy(state, player);
    case 'END_TURN':
      return state.hasRolled ? null : error('MUST_ROLL', 'Roll the dice before ending your turn.');
    default:
      return error('UNKNOWN_ACTION', 'Unknown action.');
  }
}

const isDie = (value) => Number.isInteger(value) && value >= 1 && value <= 6;

function validateStart(state, { players }, from) {
  if (state && state.phase !== 'finished') return error('ALREADY_STARTED', 'A game is already running.');
  if (!Array.isArray(players) || players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
    return error('PLAYER_COUNT', `The game needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players.`);
  }
  const wellFormed = players.every(
    (p) =>
      typeof p?.id === 'string' &&
      typeof p.name === 'string' &&
      p.name.trim() !== '' &&
      p.name.length <= MAX_NAME_LENGTH,
  );
  if (!wellFormed || new Set(players.map((p) => p.id)).size !== players.length) {
    return error('BAD_PLAYERS', 'The player list is not valid.');
  }
  // The room creator is always the first player.
  if (players[0].id !== from) return error('NOT_HOST', 'Only the room creator can start the game.');
  return null;
}

function validateBuy(state, player) {
  if (!state.hasRolled) return error('MUST_ROLL', 'Roll the dice first.');
  const square = BOARD[player.position];
  if (square.type !== 'property') return error('NOT_FOR_SALE', `${square.name} is not for sale.`);
  if (state.owners[player.position]) return error('ALREADY_OWNED', `${square.name} already has an owner.`);
  if (player.money < square.price) {
    return error('NOT_ENOUGH_MONEY', `${square.name} costs ${square.price}; you have ${player.money}.`);
  }
  return null;
}

/**
 * Applies an action that validateAction accepted. Never changes the state it is given.
 * @returns {{ state: object, events: {type: string, message: string}[] }}
 */
export function applyAction(previous, action) {
  if (action.type === 'START_GAME') {
    const state = createInitialState(action.players);
    return { state, events: [event('start', `Game started. ${currentPlayer(state).name} goes first.`)] };
  }

  const state = structuredClone(previous);
  const events = [];
  const player = currentPlayer(state);

  switch (action.type) {
    case 'ROLL_DICE':
      rollDice(state, player, action, events);
      break;
    case 'BUY': {
      const { name, price } = BOARD[player.position];
      player.money -= price;
      state.owners[player.position] = player.id;
      events.push(event('buy', `${player.name} bought ${name} for ${price}.`));
      break;
    }
    case 'END_TURN':
      nextTurn(state, events);
      break;
    case 'PLAYER_LEFT': {
      const leaver = findPlayer(state, action.id);
      events.push(event('left', `${leaver.name} left the game.`));
      removePlayer(state, leaver, 'left', events);
      break;
    }
    default:
      throw new Error(`Unknown action: ${action.type}`);
  }
  return { state, events };
}

function rollDice(state, player, { d1, d2 }, events) {
  const target = player.position + d1 + d2;
  state.hasRolled = true;
  state.lastRoll = [d1, d2];
  player.position = target % BOARD.length;
  const square = BOARD[player.position];
  events.push(event('roll', `${player.name} rolled ${d1} + ${d2} and landed on ${square.name}.`));

  if (target >= BOARD.length) {
    player.money += GO_BONUS;
    events.push(event('go', `${player.name} passed GO and collected ${GO_BONUS}.`));
  }

  if (square.type === 'tax') {
    const tax = taxFor(state, player.position);
    events.push(event('tax', `${player.name} owes ${tax} for ${square.name}.`));
    charge(state, player, tax, null, events);
  } else if (square.type === 'property') {
    const owner = findPlayer(state, state.owners[player.position]);
    if (owner && owner !== player) {
      const rent = rentFor(state, player.position);
      events.push(event('rent', `${player.name} owes ${rent} rent to ${owner.name}.`));
      charge(state, player, rent, owner, events);
    }
  }
}

/** Takes money from a player. A player who cannot pay hands over what is left and goes bankrupt. */
function charge(state, player, amount, creditor, events) {
  const paid = Math.min(player.money, amount);
  player.money -= paid;
  if (creditor) creditor.money += paid;
  if (paid < amount) {
    events.push(event('bankrupt', `${player.name} could not pay and is bankrupt.`));
    removePlayer(state, player, 'bankrupt', events);
  }
}

/** Takes a player out of the game; their properties go back on the market. */
function removePlayer(state, player, status, events) {
  const wasCurrent = player === currentPlayer(state);
  player.status = status;
  for (const [position, owner] of Object.entries(state.owners)) {
    if (owner === player.id) delete state.owners[position];
  }

  const active = state.players.filter((p) => p.status === 'active');
  if (active.length === 1) {
    state.phase = 'finished';
    state.winner = active[0].id;
    events.push(event('win', `${active[0].name} wins the game!`));
  } else if (wasCurrent) {
    nextTurn(state, events);
  }
}

function nextTurn(state, events) {
  const factorBefore = costFactor(state);
  do {
    state.turn = (state.turn + 1) % state.players.length;
    if (state.turn === 0) state.round += 1;
  } while (currentPlayer(state).status !== 'active');
  state.hasRolled = false;
  if (costFactor(state) !== factorBefore) {
    events.push(event('inflation', `Inflation! Rent and tax are now ×${costFactor(state)}.`));
  }
}
