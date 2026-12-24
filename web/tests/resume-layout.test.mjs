import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { applyLayout } from '../js/core/model.js';
import { Game } from '../js/game/game.js';
import { SnapshotCodec } from '../js/online/protocol.js';
import { loadRealCatalog } from './helpers.mjs';

test('partida reluata pastreaza tabla noua si regulile alese', () => {
  const g = new Game(loadRealCatalog());
  g.startGame([{name:'Ana',colorKey:'ROSU'}, {name:'Robot',colorKey:'ALBASTRU',isBot:true,easy:true}], null, null, 2, 'new');
  g.rerolled = true;
  const restored = new Game(loadRealCatalog());
  restored.restore(SnapshotCodec.decode(SnapshotCodec.encode(g.snapshot())), null);
  assert.equal(restored.boardLayout, 'new');
  assert.equal(restored.diceCount, 2);
  assert.equal(restored.easyMode, true);
  assert.equal(restored.rerolled, true);
});

test('configurațiile și camerele vechi folosesc tabla corectată fără a pierde progresul', () => {
  const catalog = loadRealCatalog();
  assert.deepEqual(Object.keys(catalog.layouts), ['new']);
  const seats = [{ name: 'Ana', colorKey: 'ROSU' }, { name: 'Dan', colorKey: 'ALBASTRU' }];
  const g = new Game(catalog);
  g.startGame(seats, null, null, 2, 'old', true);
  assert.equal(g.boardLayout, 'new');
  assert.equal(g.lastSetup.boardLayout, 'new');
  g.game.players[0].position = 12;
  g.game.players[0].ownedProperties.continental = 1;
  const raw = JSON.parse(SnapshotCodec.encode(g.snapshot()));
  assert.equal(raw.bl, 'new');
  for (const bl of ['old', undefined]) {
    const saved = SnapshotCodec.decode(JSON.stringify({ ...raw, bl }));
    assert.equal(saved.boardLayout, 'new');
    const resumed = new Game(catalog);
    resumed.restore(saved, null);
    assert.deepEqual(JSON.parse(SnapshotCodec.encode(resumed.snapshot())), raw);
    assert.equal(resumed.rapidMode, true);
    assert.equal(resumed.diceCount, 2);
    applyLayout(catalog, bl);
    assert.equal(catalog.boardImage, 'img/tabla_noua.webp');
    assert.deepEqual(catalog.positions[0], [.2294, .8761]);
    assert.deepEqual(catalog.startMarker, [.137, .884]);
  }
});

test('imaginea veche a dispărut din aplicație și din cache-ul offline', () => {
  const worker = readFileSync(new URL('../service-worker.js', import.meta.url), 'utf8');
  assert.ok(worker.includes("'./img/tabla_noua.webp'"));
  assert.ok(!worker.includes('tabla_privatizare.webp'));
  assert.ok(!existsSync(new URL('../img/tabla_privatizare.webp', import.meta.url)));
});
