import { describe, expect, it } from 'vitest';
import { BOARD, GO_BONUS, START_MONEY, groupPositions } from '../src/game/board.js';
import { applyAction, costFactor, createInitialState, currentPlayer, rentFor, taxFor, validateAction } from '../src/game/rules.js';

const PLAYERS = [
  { id: 'a', name: 'Ali' },
  { id: 'b', name: 'Ayşe' },
  { id: 'c', name: 'Can' },
];
const roll = (d1, d2) => ({ type: 'ROLL_DICE', d1, d2 });
const newGame = (count = 3) => createInitialState(PLAYERS.slice(0, count));

/** Validates and applies, like a peer does. */
function play(state, from, action) {
  expect(validateAction(state, action, from)).toBeNull();
  return applyAction(state, action).state;
}
const codeOf = (state, action, from) => validateAction(state, action, from)?.code;

describe('board', () => {
  it('has 16 squares with 10 properties in 5 colour pairs', () => {
    const properties = BOARD.filter((square) => square.type === 'property');
    expect(BOARD).toHaveLength(16);
    expect(properties).toHaveLength(10);
    const groups = [...new Set(properties.map((p) => p.group))];
    expect(groups).toHaveLength(5);
    for (const group of groups) expect(groupPositions(group)).toHaveLength(2);
  });
});

describe('START_GAME', () => {
  const start = (players) => ({ type: 'START_GAME', players });

  it('gives every player the starting money on GO', () => {
    const state = play(null, 'a', start(PLAYERS));
    expect(state.players.every((p) => p.money === START_MONEY && p.position === 0)).toBe(true);
    expect(currentPlayer(state).id).toBe('a');
  });

  it('rejects a non-creator, a bad player count and malformed players', () => {
    expect(codeOf(null, start(PLAYERS), 'b')).toBe('NOT_HOST');
    expect(codeOf(null, start(PLAYERS.slice(0, 1)), 'a')).toBe('PLAYER_COUNT');
    expect(codeOf(null, start([PLAYERS[0], PLAYERS[0]]), 'a')).toBe('BAD_PLAYERS');
    expect(codeOf(null, start([PLAYERS[0], null]), 'a')).toBe('BAD_PLAYERS');
    expect(codeOf(newGame(), start(PLAYERS), 'a')).toBe('ALREADY_STARTED');
  });
});

describe('ROLL_DICE', () => {
  it('moves the token without changing the previous state', () => {
    const before = newGame();
    const after = play(before, 'a', roll(2, 3));
    expect(after.players[0].position).toBe(5);
    expect(before.players[0].position).toBe(0);
  });

  it('pays the bonus when passing GO', () => {
    const state = newGame();
    state.players[0].position = 14;
    const after = play(state, 'a', roll(1, 3));
    expect(after.players[0]).toMatchObject({ position: 2, money: START_MONEY + GO_BONUS - BOARD[2].amount });
  });

  it('pays the bonus when landing exactly on GO', () => {
    const state = newGame();
    state.players[0].position = 12;
    expect(play(state, 'a', roll(1, 3)).players[0]).toMatchObject({ position: 0, money: START_MONEY + GO_BONUS });
  });

  it('charges tax', () => {
    expect(play(newGame(), 'a', roll(1, 1)).players[0].money).toBe(START_MONEY - BOARD[2].amount);
  });

  it('moves rent from the visitor to the owner', () => {
    const state = newGame();
    state.owners[5] = 'b';
    const after = play(state, 'a', roll(2, 3));
    expect(after.players[0].money).toBe(START_MONEY - BOARD[5].rent);
    expect(after.players[1].money).toBe(START_MONEY + BOARD[5].rent);
  });

  it('doubles rent for a full colour pair', () => {
    const state = newGame();
    state.owners = { 5: 'b', 6: 'b' };
    expect(rentFor(state, 5)).toBe(BOARD[5].rent * 2);
  });

  it('charges nothing on your own property', () => {
    const state = newGame();
    state.owners[5] = 'a';
    expect(play(state, 'a', roll(2, 3)).players[0].money).toBe(START_MONEY);
  });

  it('rejects out-of-turn, repeated, invalid and spectator rolls', () => {
    const state = newGame();
    expect(codeOf(state, roll(1, 2), 'b')).toBe('NOT_YOUR_TURN');
    expect(codeOf(state, roll(0, 7), 'a')).toBe('BAD_DICE');
    expect(codeOf(state, roll(1, 2), 'stranger')).toBe('SPECTATOR');
    expect(codeOf(play(state, 'a', roll(2, 2)), roll(1, 2), 'a')).toBe('ALREADY_ROLLED');
  });
});

describe('BUY', () => {
  it('takes the price and records the owner', () => {
    const state = play(play(newGame(), 'a', roll(2, 3)), 'a', { type: 'BUY' });
    expect(state.owners[5]).toBe('a');
    expect(state.players[0].money).toBe(START_MONEY - BOARD[5].price);
  });

  it('rejects a purchase that is not allowed', () => {
    const buy = { type: 'BUY' };
    expect(codeOf(newGame(), buy, 'a')).toBe('MUST_ROLL');
    expect(codeOf(play(newGame(), 'a', roll(2, 2)), buy, 'a')).toBe('NOT_FOR_SALE');
    const landed = play(newGame(), 'a', roll(2, 3));
    expect(codeOf({ ...landed, owners: { 5: 'b' } }, buy, 'a')).toBe('ALREADY_OWNED');
    landed.players[0].money = 10;
    expect(codeOf(landed, buy, 'a')).toBe('NOT_ENOUGH_MONEY');
  });
});

describe('inflation', () => {
  it('raises rent and tax by half after every five rounds', () => {
    const state = newGame();
    expect([1, 5, 6, 11].map((round) => costFactor({ ...state, round }))).toEqual([1, 1, 1.5, 2]);
    expect(rentFor({ ...state, round: 6 }, 5)).toBe(BOARD[5].rent * 1.5);
    expect(taxFor({ ...state, round: 6 }, 2)).toBe(BOARD[2].amount * 1.5);
  });

  it('counts a round when the turn wraps, even if the first player is out', () => {
    let state = play(newGame(), 'b', { type: 'PLAYER_LEFT', id: 'a' });
    expect(state).toMatchObject({ turn: 1, round: 1 });
    for (const id of ['b', 'c']) state = play(play(state, id, roll(2, 2)), id, { type: 'END_TURN' });
    expect(state).toMatchObject({ turn: 1, round: 2 });
  });
});

describe('turns, bankruptcy and leaving', () => {
  it('ends a turn only after rolling, and wraps around', () => {
    let state = newGame(2);
    expect(codeOf(state, { type: 'END_TURN' }, 'a')).toBe('MUST_ROLL');
    for (const id of ['a', 'b']) state = play(play(state, id, roll(2, 2)), id, { type: 'END_TURN' });
    expect(currentPlayer(state).id).toBe('a');
  });

  it('allows paying down to exactly 0', () => {
    const state = newGame();
    state.players[0].money = BOARD[2].amount;
    expect(play(state, 'a', roll(1, 1)).players[0]).toMatchObject({ money: 0, status: 'active' });
  });

  it('bankrupts a player who cannot pay, frees their property and passes the turn', () => {
    const state = newGame();
    state.players[0].money = 30;
    state.owners = { 5: 'b', 9: 'a' };
    const after = play(state, 'a', roll(2, 3));
    expect(after.players[0]).toMatchObject({ money: 0, status: 'bankrupt' });
    expect(after.players[1].money).toBe(START_MONEY + 30);
    expect(after.owners).toEqual({ 5: 'b' });
    expect(after).toMatchObject({ turn: 1, hasRolled: false, phase: 'playing' });
  });

  it('declares the last player standing the winner', () => {
    const state = play(newGame(2), 'b', { type: 'PLAYER_LEFT', id: 'a' });
    expect(state).toMatchObject({ phase: 'finished', winner: 'b' });
    expect(codeOf(state, roll(1, 1), 'b')).toBe('GAME_OVER');
  });

  it('skips a player who left', () => {
    let state = play(newGame(), 'a', { type: 'PLAYER_LEFT', id: 'b' });
    expect(codeOf(state, { type: 'PLAYER_LEFT', id: 'b' }, 'a')).toBe('UNKNOWN_PLAYER');
    state = play(play(state, 'a', roll(2, 2)), 'a', { type: 'END_TURN' });
    expect(currentPlayer(state).id).toBe('c');
  });
});
