import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { propertyMiniature } from '../js/game/propertyStories.js';
import { BoardView, walkDuration } from '../js/game/board.js';
import { sceneFor } from '../js/game/propertyScene.js';
import { previewTitle } from '../js/game/propertyCards.js';
import { feltCoverage, windAt, exposedAt, arrivalAt } from '../js/game/tableSurface.js';
import { Game } from '../js/game/game.js';
import { loadRealCatalog, readData } from './helpers.mjs';
import { GameScreen } from '../js/game/gameScreen.js';
import { TILE_FRAMES } from '../js/game/tileFrames.js';
import { buildCatalog, PIECES, TILE } from '../js/core/model.js';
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

test('rama urmează destinația, apoi se stinge la sosire, înainte de cumpărare', () => {
  const pawn = { moving: true, target: 7 };
  const board = Object.assign(Object.create(BoardView.prototype), {
    canvas: { clientWidth: 800 }, pointers: new Map(), anims: new Map([['p1', pawn]]),
    model: { activePlayerId: 'p1', landedTile: null }, reducedMotion: { matches: false },
    catalog: loadRealCatalog(),
  });
  assert.equal(board.landingTarget(), 7);
  assert.equal(board.needsFrames(), true);
  pawn.arrived = true;
  assert.equal(board.landingTarget(), null);
  pawn.moving = false;
  assert.equal(board.needsFrames(), false);

  Object.assign(pawn, { moving: true, target: -1, arrived: false });
  assert.equal(board.catalog.board[board.landingTarget()].type, TILE.RECHEMAT);
  pawn.recallFlight = 0;
  assert.equal(board.landingTarget(), null);
});

test('previzualizarea de la START, trecerea peste START și aruncările repetate', () => {
  const board = Object.assign(Object.create(BoardView.prototype), {
    canvas: { clientWidth: 800 }, pointers: new Map(), anims: new Map(),
    model: {}, reducedMotion: { matches: false }, catalog: loadRealCatalog(),
  });
  const preview = (position, values, skipTurns = 0) =>
    GameScreen.prototype.previewIndex.call(board, { position, skipTurns }, values);
  assert.equal(preview(-1, [1]), 0);
  assert.equal(preview(-1, [3, 5]), 7);
  assert.equal(preview(36, [3]), 2);
  assert.equal(preview(29, [4], 1), null);
  for (const target of [0, null, 7, null]) {
    board.model.landedTile = target;
    assert.equal(board.landingTarget(), target);
    assert.equal(board.needsFrames(), target != null);
  }
  board.model.landedTile = 0;
  board.model.effectsEnabled = false;
  assert.equal(board.needsFrames(), false);
  board.model.drawKind = 'telex';
  assert.equal(board.needsFrames(), true);
  board.reducedMotion.matches = true;
  assert.equal(board.needsFrames(), false);
});

test('cele 37 de contururi urmăresc traseul pe fiecare tablă și păstrează formele speciale', () => {
  const { layouts } = buildCatalog(...['board', 'actions', 'cards', 'board_new', 'marea', 'national']
    .map(name => readData(name + '.json')));
  for (const [layout, { positions }] of Object.entries(layouts)) {
    const frames = TILE_FRAMES[layout];
    assert.equal(frames.length, 37);
    positions.forEach(([x, y], i) => {
      const f = frames[i];
      assert.ok(Math.abs(x - f.x) < f.w / 2 && Math.abs(y - f.y) < f.h / 2, layout + ' ' + i);
      assert.ok(f.w > 0 && f.h > 0 && f.w < .1 && f.h < .15);
      if (f.polygon) assert.equal(f.polygon.length % 2, 0);
    });
    for (const i of [1, 7, 10, 14, 17, 20, 25, 29, 34, 36]) assert.ok(frames[i].polygon);
  }
});

test('marcajele, inclusiv numărul de anexe, se desenează numai în zona decupată', () => {
  const board = Object.assign(Object.create(BoardView.prototype), {
    catalog: { layout: 'national', actions: { a: { annexes: [{}, {}] } } },
    model: { players: [{ color: 'ROSU', ownedProperties: { a: 1 } }], propertyTiles: {} },
  });
  let clips = 0, labels = 0, clipped = false;
  const ctx = {
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, ellipse() {}, save() {},
    clip() { clipped = true; clips++; }, restore() { clipped = false; },
    createLinearGradient: () => ({ addColorStop() {} }), measureText: () => ({ width: 120 }),
    fillRect() { assert.ok(clipped); }, strokeText() { assert.ok(clipped); },
    fillText(label) { assert.ok(clipped); assert.equal(label, '1/2'); labels++; },
  };
  for (const i of [0, 1, 7, 36]) {
    board.model.propertyTiles.a = i;
    board.drawMarkers(ctx, 5, 6, 1000, 600);
    assert.equal(clipped, false);
  }
  assert.equal(clips, 4);
  assert.equal(labels, 4);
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

test('cartonașul titlului revine la refuz și dispare la cumpărare, chiar și fără anexe', () => {
  const state = { players: [{ ownedProperties: {} }, { ownedProperties: {} }] };
  const offer = { propertyId: 'national_1', option: { type: 'TITLE' } };
  const dialog = { type: 'BUY', offer };
  assert.equal(previewTitle(state, dialog), 'national_1');
  assert.equal(previewTitle(state, { type: 'BANK_FEE', offer }), null);
  assert.equal(previewTitle(state, dialog), 'national_1');
  state.players[1].ownedProperties.national_1 = 0;
  assert.equal(previewTitle(state, dialog), null);
  assert.equal(previewTitle(state, { type: 'RENT' }), null);
  delete state.players[1].ownedProperties.national_1;
  assert.equal(previewTitle(state, { type: 'BUY', offer: { ...offer, option: { type: 'ANNEX' } } }), null);
});

test('oferta folosește titlurile statice din cache și nu mai încarcă filmul', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const sw = read('service-worker.js');
  assert.match(sw, /js\/game\/propertyCards\.js/);
  assert.doesNotMatch(sw + read('js/game/gameScreen.js'), /propertyScene\.js|createPropertyScene/);
  for (const { id } of readData('actions.json').properties) {
    const path = `carti/act_${id}_t.webp`;
    assert.ok(sw.includes(`'./${path}'`), path);
    assert.ok(existsSync(new URL('../' + path, import.meta.url)), path);
  }
});

test('la revânzare, salvare și reluare nu reapare prezentarea unui titlu deja cumpărat', () => {
  const catalog = buildCatalog(...['board','actions','cards','board_new','marea','national']
    .map(name => readData(name + '.json')));
  const seats = [{ name: 'Ana', colorKey: 'ROSU' }, { name: 'Dan', colorKey: 'MOV' }];
  for (const [layout, id] of [['new', 'continental'], ['marea', 'kandia'], ['national', 'national_1']]) {
    const g = new Game(catalog);
    g.startGame(seats, 50000, null, 1, layout);
    g.currentPlayer.position = g.tileOf(id) - 1;
    g.roll(1);
    const dialog = g.activeDialog;
    assert.equal(previewTitle(g.game, dialog), id);
    const before = g.game;
    g.acceptOffer();
    assert.equal(previewTitle(before, dialog), id);
    const debt = { debtorId: 'p0', creditorId: null, amount: 100, reason: 'test' };
    g.game = g.engine.settleDebt(g.game, debt, [{ propertyId: id }]).state;
    assert.equal(g.engine.ownerOf(g.game, id), null);
    assert.equal(previewTitle(g.game, dialog), null);
    const resumed = new Game(catalog);
    resumed.restore(SnapshotCodec.decode(SnapshotCodec.encode(g.snapshot())), null);
    resumed.endTurn();
    resumed.acknowledgeHandover();
    resumed.currentPlayer.position = resumed.tileOf(id) - 1;
    resumed.roll(1);
    assert.equal(resumed.activeDialog.offer.option.type, 'TITLE');
    assert.equal(previewTitle(resumed.game, resumed.activeDialog), null);
    resumed.acceptOffer();
    assert.equal(resumed.currentPlayer.ownedProperties[id], 0);
    assert.deepEqual(resumed.game.purchasedTitles, [id]);
    resumed.startGame(seats, 50000, null, 1, layout);
    assert.equal(previewTitle(resumed.game, dialog), id);
  }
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
