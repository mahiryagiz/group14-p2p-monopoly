# P2P Monopoly

Group 14 · SENG315 & SENG451 · Homework III · Pattern: **Peer-to-Peer** · Project: **Multiplayer Game**

A small 2D Monopoly for 2–4 players. Browsers connect directly to each other and each keeps its own copy of the game state. There is no game server.

**Play it:** https://mahiryagiz.github.io/group14-p2p-monopoly/

## Run

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # unit tests
npm run build    # static site in dist/
```

GitHub Actions tests and builds every pull request, and publishes `main` to GitHub Pages.
`dist/` also works on any other static host.
**Play on this device** runs a whole game in one tab, without the network.

## Rules

- 16 squares: GO, 10 properties in 5 colour pairs, 2 taxes, Jail (visit only), Free Parking and Tea Garden (nothing happens there).
- Everyone starts with 1,500. Passing GO pays 200.
- Rent doubles when the owner holds both properties of a colour.
- Rent and tax rise by half the base price every 5 rounds, so every game ends.
- A player who cannot pay is bankrupt; their properties go back on sale. The last player standing wins.

Prices and rents are in `src/game/board.js`.

## Architecture

![Four layers inside one peer, and direct links between three peers](docs/architecture.png)

Every peer runs the same four layers:

| Layer | Folder | Responsibility | Interface |
| --- | --- | --- | --- |
| UI | `src/ui/` | Screens and buttons | reads `onState`, sends `dispatch` |
| State sync | `src/sync/` | Order, hash, snapshot | `createRoom`, `joinRoom`, `dispatch`, `onState`, `onTraffic`, `leave` |
| Game logic | `src/game/` | Rules as pure functions | `createInitialState`, `validateAction`, `applyAction` |
| P2P network | `src/net/` | Full mesh of WebRTC channels | `createRoom`, `joinRoom`, `send`, `broadcast`, `close`, `selfId`, `onMessage`, `onPeerJoin`, `onPeerLeave` |

The public PeerJS server only helps browsers find each other. Moves travel over the WebRTC channels between the peers.

### Messages

`{ type, from, seq, payload, hash }`

| type | Sent when | payload |
| --- | --- | --- |
| `HELLO` | two peers connect | `{ name }` |
| `PEERS` | to a newcomer, to complete the mesh | `{ ids }` |
| `SNAPSHOT_REQUEST` | on joining, or after a mismatch | `{}` |
| `SNAPSHOT` | in reply | `{ state, seq }` |
| `ACTION` | a player makes a move | `START_GAME`, `ROLL_DICE`, `BUY`, `END_TURN`, `PLAYER_LEFT` |
| `PING` / `PONG` | every 5 s, and in reply; a peer silent for 30 s counts as gone | `{}` |
| `LEAVE` | a tab closes | `{}` |

`seq` grows by 1 per `ACTION`. `hash` is the hash of the state after it.

### State sync

- **Order:** a peer applies move `seq` n+1 only after move n. Early moves wait in a buffer and repeats are ignored.
- **Checks:** every peer checks every move with the same rules, then compares its own state hash with the one in the message.
- **Repair:** a peer that joins late, misses a move for 1.5 s or gets a different hash asks for a `SNAPSHOT` of the whole state.
- **Coordinator:** the first active, connected player (before the game, the room creator). Its copy wins when two peers disagree.
- **Leaving:** only the coordinator sends `PLAYER_LEFT`, so each departure is applied once.

## Known limitations

- The current player's own browser rolls the dice, so a modified client could choose its roll.
- After the room creator leaves, the game goes on but nobody new can join.
- Reloading the page counts as leaving the game.
- There is no TURN relay: the ones built into PeerJS are offline. Players on networks without a direct path to each other, such as mobile data, may not be able to join. **Play on this device** works on any network.
- Closing a tab can take up to 30 s to be noticed. **Leave game** is noticed at once.
- In a stress test with far more lost and reordered messages than normal play, 4 of 1,500 simulated games ended out of sync.
