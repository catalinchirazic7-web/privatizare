import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { requestScreenWakeLock } from '../js/ui/display.js';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('nici jocul, nici lansarea din pictogramă nu cer ecran complet', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.orientation, 'landscape');
  assert.match(read('index.html'), /id="rotate-hint"/);
  for (const file of ['js/app.js', 'js/ui/display.js', 'js/ui/menus.js', 'js/game/gameScreen.js']) {
    assert.doesNotMatch(read(file), /(?:request|enter)Fullscreen/i, file);
  }
  assert.match(read('service-worker.js'), /'\.\/js\/ui\/display\.js'/);
});

test('ecranul rămâne aprins numai cu permisiune deja acordată', async () => {
  const requests = [];
  const lock = {};
  const wakeLock = { request(type) { requests.push(type); return lock; } };
  for (const state of ['prompt', 'denied', 'granted']) {
    const permissions = { query: async () => ({ state }) };
    const result = await requestScreenWakeLock({ wakeLock, permissions });
    assert.equal(result, state === 'granted' ? lock : null);
  }
  assert.deepEqual(requests, ['screen']);
});

test('o permisiune necunoscută nu declanșează o solicitare sau o eroare în joc', async () => {
  let requests = 0;
  const wakeLock = { request() { requests++; } };
  const permissions = { query: async () => { throw new TypeError('unsupported'); } };
  assert.equal(await requestScreenWakeLock({ wakeLock }), null);
  assert.equal(await requestScreenWakeLock({ wakeLock, permissions }), null);
  assert.equal(requests, 0);
});
