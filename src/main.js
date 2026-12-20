import '../style.css';
import { startApp } from './ui/app.js';
import { createNetwork } from './net/peer.js';
import { createSync } from './sync/sync.js';
import { createLocalSync } from './sync/local.js';

// Wires the layers together: the UI only ever sees a sync object, never the network.
startApp({
  root: document.querySelector('#app'),
  createOnlineSync: () => createSync(createNetwork()),
  createLocalSync,
});
