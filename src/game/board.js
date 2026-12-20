// All numbers and names on the board live here. Squares are listed clockwise from GO.

export const START_MONEY = 1500;
export const GO_BONUS = 200;

// Inflation: every few rounds rent and tax go up, so a game always reaches an end.
export const INFLATION_ROUNDS = 5;
export const INFLATION_STEP = 0.5;

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;

const property = (name, group, price, rent) => ({ type: 'property', name, group, price, rent });

export const BOARD = [
  { type: 'go', name: 'GO' },
  property('Balat', 'brown', 120, 60),
  { type: 'tax', name: 'Bridge Toll', amount: 150 },
  property('Fener', 'brown', 140, 70),
  { type: 'jail', name: 'Jail' },
  property('Moda', 'blue', 200, 100),
  property('Kadıköy', 'blue', 220, 110),
  property('Karaköy', 'orange', 260, 130),
  { type: 'parking', name: 'Free Parking' },
  property('Galata', 'orange', 280, 140),
  property('Beşiktaş', 'red', 320, 160),
  property('Ortaköy', 'red', 340, 170),
  { type: 'rest', name: 'Tea Garden' },
  property('Nişantaşı', 'green', 400, 200),
  { type: 'tax', name: 'Income Tax', amount: 200 },
  property('Bebek', 'green', 450, 225),
];

/** Positions of every property in a colour group. */
export function groupPositions(group) {
  return BOARD.flatMap((square, position) => (square.group === group ? [position] : []));
}
