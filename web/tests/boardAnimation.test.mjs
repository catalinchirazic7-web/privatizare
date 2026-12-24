import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { propertyMiniature } from '../js/game/propertyStories.js';
import { BoardView, walkDuration } from '../js/game/board.js';
import { previewTitle, sceneFor } from '../js/game/propertyScene.js';
import { feltCoverage, windAt, exposedAt, arrivalAt } from '../js/game/tableSurface.js';
import { Game } from '../js/game/game.js';
import { loadRealCatalog } from './helpers.mjs';
import { PIECES } from '../js/core/model.js';
import { RoomRules, SnapshotCodec } from '../js/online/protocol.js';
import { tileHint } from '../js/game/visuals.js';

test('banca afișează suma încasată', () => {
  assert.equal(tileHint({ type: 'BANK' }), 'Primești 5.000 ECU de la bancă.');
});

test('pionul parcurge căsuțele continuu într-o singură animație', async () => {
  const originalRaf = globalThis.requestAnimationFrame;
  const frames = [];
  globalThis.requestAnimationFrame = (callback) => frames.push(callback);
  try {
    const board = Object.create(BoardView.prototype);
    board.running = true;
    let steps = 0;
    board.onStep = () => steps++;
    const pawn = { v: 2, token: 1 };
    const finished = board.walk(pawn, 3, 1);
    const start = performance.now();
    const duration = walkDuration(3);
    assert.ok(duration > 0 && duration < 3 * 430);
    for (const fraction of [1/6, 2/6, 3/6, 4/6, 5/6, 1]) {
      const offset = duration * fraction + 1;
      assert.equal(frames.length, 1);
      frames.shift()(start + offset);
      if (fraction === .5) assert.ok(pawn.v > 3 && pawn.v < 4);
    }
    assert.equal(await finished, true);
    assert.equal(pawn.v, 5);
    assert.equal(steps, 3);
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
  }
});

test('mersul înainte și înapoi păstrează o durată progresivă până la două zaruri', () => {
  assert.equal(walkDuration(0), 0);
  for (let steps = 1; steps <= 12; steps++) {
    assert.equal(walkDuration(steps), walkDuration(-steps));
    assert.ok(walkDuration(steps) > walkDuration(steps - 1));
  }
  assert.ok(walkDuration(6) <= 1300);
  assert.ok(walkDuration(12) <= 2000);
});

test('la mișcare redusă sosirea se anunță o singură dată, după actualizarea modelului', async () => {
  const events = [];
  const pawn = { id: 'a', v: 34, token: 0 };
  const board = Object.assign(Object.create(BoardView.prototype), {
    running: true, anims: new Map([['a', pawn]]), catalog: { positions: Array(37) },
    wake() {}, reducedMotion: { matches: true }, dieBusy: () => false,
    onBusyChange: (busy) => events.push(busy), onArrive: (id) => events.push(id),
  });
  const first = board.animateTo(pawn, 2);
  assert.deepEqual(events, [true]);
  await first;
  assert.equal(pawn.v, 2);
  assert.deepEqual(events, [true, 'a', false]);

  const cancelled = board.animateTo(pawn, 7);
  board.resetPawns();
  await cancelled;
  assert.equal(pawn.v, 2);
  assert.deepEqual(events, [true, 'a', false, true]);
  assert.equal(board.lastBusy, false);
});

test('pulsul se oprește la expirare, iar extragerile nu țin tabla activă cu mișcare redusă', () => {
  const board = Object.assign(Object.create(BoardView.prototype), {
    canvas: { clientWidth: 800 }, pointers: new Map(), anims: new Map(), highlightUntil: 0,
    model: { landedTile: 0 }, reducedMotion: { matches: false },
  });
  assert.equal(board.needsFrames(), false);
  board.model.drawKind = 'telex';
  assert.equal(board.needsFrames(), true);
  board.reducedMotion.matches = true;
  assert.equal(board.needsFrames(), false);
});

test('fiecare acțiune are o miniatură distinctă disponibilă și în cache-ul PWA', () => {
  const read = (file) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  const sw = read('service-worker.js');
  const scenes = new Set();
  for (const catalog of ['actions', 'marea', 'national']) {
    const props = JSON.parse(read(`data/${catalog}.json`)).properties;
    assert.ok(props.length > 0);
    for (const { id } of props) {
      assert.ok(sceneFor(id), id);
      const scene = propertyMiniature(id);
      assert.ok(scene, id);
      const asset = scene.backgroundImage.match(/^url\("(.+)"\)$/)[1];
      assert.ok(sw.includes(`'./${asset}'`), asset);
      assert.ok(existsSync(new URL('../' + asset, import.meta.url)), asset);
      const key = scene.backgroundImage + scene.backgroundPosition;
      assert.ok(!scenes.has(key), `Miniatură repetată pentru ${id}`);
      scenes.add(key);
    }
  }
  assert.equal(scenes.size, 66);
  assert.equal(propertyMiniature('necunoscut'), null);
});

test('filmul revine la refuz și dispare la cumpărare, chiar și fără anexe', () => {
  const state = { players: [{ ownedProperties: {} }, { ownedProperties: {} }] };
  const offer = { propertyId: 'national_1', option: { type: 'TITLE' } };
  const dialog = { type: 'BUY', offer };
  assert.equal(previewTitle(state, dialog), 'national_1');
  assert.equal(previewTitle(state, { type: 'BANK_FEE', offer }), null);
  assert.equal(previewTitle(state, dialog), 'national_1');
  state.players[1].ownedProperties.national_1 = 0;
  assert.equal(previewTitle(state, dialog), null);
  assert.equal(previewTitle(state, { type: 'RENT' }), null);
  assert.equal(previewTitle(state, { type: 'BUY', offer: { ...offer, option: { type: 'ANNEX' } } }), null);
});

test('tema schimbă doar postavul, păstrează traseul, inscripțiile și emblemele', () => {
  assert.equal(feltCoverage(0, 130, 80), 1);
  for (const rgb of [[235, 230, 215], [12, 12, 12], [245, 128, 10], [232, 15, 163]]) {
    assert.equal(feltCoverage(...rgb), 0);
  }
});

test('toate figurinele se păstrează în cameră și în salvări indiferent de culoare', () => {
  for (const { id } of PIECES) {
    const room = { stage: 'LOBBY', hostId: 'p0', players: [
      { id: 'p0', name: 'Ana', role: 'HOST', color: 'ROSU', piece: id },
      { id: 'p1', name: 'Dan', role: 'GUEST', color: 'MOV', piece: id },
    ] };
    const lobby = RoomRules.fromMap(RoomRules.toMap(room));
    assert.deepEqual(lobby.players, room.players);
    const game = new Game(loadRealCatalog());
    game.startGame(lobby.players.map(p => ({ ...p, colorKey: p.color })));
    const copy = SnapshotCodec.decode(SnapshotCodec.encode(game.snapshot()));
    assert.deepEqual(copy.state.players.map(p => [p.piece, p.color]), [[id, 'ROSU'], [id, 'MOV']]);
  }
});

test('camerele vechi și formele de pion necunoscute folosesc pionul clasic', () => {
  const game = new Game(loadRealCatalog());
  game.startGame([{ name: 'Ana', colorKey: 'ROSU' }, { name: 'Dan', colorKey: 'MOV', piece: 'invalid' }]);
  const copy = SnapshotCodec.decode(SnapshotCodec.encode(game.snapshot()));
  assert.ok(copy.state.players.every(p => !('piece' in p)));
});

test('rafalele își schimbă direcția, ritmul, durata și intensitatea', () => {
  const winds = Array.from({ length: 10 }, (_, n) => windAt(15 * n, 137));
  assert.deepEqual(new Set(winds.map(w => w.dir)), new Set([-1, 1]));
  assert.ok(new Set(winds.slice(1).map((w, i) => Math.round(w.start - winds[i].start))).size > 1);
  assert.ok(new Set(winds.map(w => Math.round(w.duration))).size > 1);
  assert.ok(new Set(winds.map(w => Math.round(w.strength * 10))).size > 1);
  for (const w of winds) {
    for (const x of [0, .25, .5, .75, 1]) {
      const current = windAt(arrivalAt(w, x), 137);
      assert.ok(Math.abs(current.front - x) < .00001);
      assert.equal(Math.sign(current.speed), w.dir);
    }
  }
});

test('zăpada și frunzele se refac în 30 s de la trecerea vântului prin fiecare punct', () => {
  for (const w of [windAt(0), windAt(15), windAt(30)]) {
    for (const x of [0, .25, .5, .75, 1]) {
      const arrival = arrivalAt(w, x);
      const exposure = age => exposedAt(w, x, arrival + age);
      assert.equal(exposure(0), 0);
      assert.equal(exposure(1), 1);
      assert.ok(exposure(10) > .75);
      assert.ok(exposure(15) > .5 && exposure(15) < .7);
      assert.ok(exposure(25) > 0 && exposure(25) < .2);
      assert.equal(exposure(30), 0);
      assert.equal(exposure(36), 0);
    }
  }
});

test('sosirea următoarei rafale nu șterge urma celei anterioare', () => {
  const previous = windAt(0);
  const next = windAt(15);
  const now = arrivalAt(next, .5) + 1;
  assert.ok(exposedAt(previous, .5, now) > 0);
  assert.equal(exposedAt(next, .5, now), 1);
});
