# P2P Monopoly

Group 14 · SENG315 & SENG451 · Homework III · Pattern: **Peer-to-Peer** · Project: **Multiplayer Game**

A small 2D Monopoly for 2–4 players. Browsers connect directly to each other and each keeps its own copy of the game state. There is no game server.

## Run

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run build    # static site in dist/
```

`dist/` can be hosted on any static host (Netlify, GitHub Pages, Cloudflare Pages).
**Play on this device** runs a whole game in one tab, without the network.

## Rules

- 16 squares: GO, 10 properties in 5 colour pairs, 2 taxes, Jail (visit only), Free Parking and Tea Garden (nothing happens there).
- Everyone starts with 1,500. Passing GO pays 200.
- Rent doubles when the owner holds both properties of a colour.
- Rent and tax rise by half the base price every 5 rounds, so every game ends.
- A player who cannot pay is bankrupt; their properties go back on sale. The last player standing wins.

Prices and rents are in `src/game/board.js`.

## Architecture

Every peer runs the same four layers:

| Layer | Folder | Responsibility | Interface |
| --- | --- | --- | --- |
| UI | `src/ui/` | Screens and buttons | reads `onState`, sends `dispatch` |
| State sync | `src/sync/` | Order, hash, snapshot | `createRoom`, `joinRoom`, `dispatch`, `onState`, `onTraffic`, `leave` |
| Game logic | `src/game/` | Rules as pure functions | `createInitialState`, `validateAction`, `applyAction` |
| P2P network | `src/net/` | Full mesh of WebRTC channels | `createRoom`, `joinRoom`, `send`, `broadcast`, `close`, `selfId`, `onMessage`, `onPeerJoin`, `onPeerLeave` |

The public PeerJS server only helps browsers find each other; moves never pass through it.

### Messages

`{ type, from, seq, payload, hash }`

| type | Sent when | payload |
| --- | --- | --- |
| `HELLO` | two peers connect | `{ name }` |
| `PEERS` | to a newcomer, to complete the mesh | `{ ids }` |
| `SNAPSHOT_REQUEST` | on joining, or after a mismatch | `{}` |
| `SNAPSHOT` | in reply | `{ state, seq }` |
| `ACTION` | a player makes a move | `START_GAME`, `ROLL_DICE`, `BUY`, `END_TURN`, `PLAYER_LEFT` |
| `LEAVE` | a tab closes | `{}` |

`seq` grows by 1 per `ACTION`. `hash` is the hash of the state after it.
