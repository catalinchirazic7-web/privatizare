import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';
import { OnlineController } from '../js/online/controller.js';

test('Controlerele celor trei table reutilizează o singură conexiune Firebase', async () => {
  // Înlocuim doar modulele CDN. A doua inițializare simulată reproduce duplicate-app.
  const app = "let created=false; export function initializeApp(){if(created)throw Error('duplicate-app');created=true;return {}}";
  const db = "export function getDatabase(){return {}}; export let ref,get,push,set,remove,onValue,onChildAdded,onDisconnect,runTransaction";
  const auth = "export function getAuth(){return {}}; export let signInAnonymously";
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.startsWith('https://cdn.jsdelivr.net/npm/')) return next(specifier, context);
      const source = specifier.includes('@firebase/app@') ? app : specifier.includes('@firebase/auth@') ? auth : db;
      return {url:'data:text/javascript,' + encodeURIComponent(source), shortCircuit:true};
    },
  });
  try {
    const { FirebaseRoomBackend } = await import('../js/online/firebaseBackend.js');
    const controllers = ['old','national','marea'].map(boardLayout =>
      new OnlineController(FirebaseRoomBackend.connect(), {}, {boardLayout}));
    for (const ctl of controllers) assert.equal(ctl.backend, controllers[0].backend);
  } finally {
    hooks.deregister();
  }
});
