// Regresie: BoardView trebuie să poată porni și să se „trezească” fără ca bucla de cadre să arunce
// „Cannot set properties of undefined (setting 'frame')” (bucla nelegată din prototip).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardView } from '../js/game/board.js';
import { zoomPlayer } from '../js/game/gameScreen.js';
import { loadRealCatalog } from './helpers.mjs';

// Context 2D de probă: orice metodă e no-op, orice proprietate scrisă rămâne.
function fakeContext() {
  const gradient = () => ({ addColorStop() {} });
  const props = { createLinearGradient: gradient, createRadialGradient: gradient };
  return new Proxy(props, {
    get: (target, key) => (key in target ? target[key] : () => ({ width: 0, data: [] })),
    set: (target, key, value) => { target[key] = value; return true; },
  });
}

function fakeCanvas() {
  return {
    width: 0, height: 0, clientWidth: 800, clientHeight: 600,
    getContext: () => fakeContext(),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    addEventListener() {}, setPointerCapture() {},
  };
}

function withBrowser(t) {
  const queue = [];
  const saved = {
    raf: globalThis.requestAnimationFrame, win: globalThis.window, image: globalThis.Image,
    ro: globalThis.ResizeObserver, ls: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'),
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } });
  globalThis.requestAnimationFrame = (cb) => queue.push(cb);
  globalThis.window = { devicePixelRatio: 1, addEventListener() {} };
  globalThis.Image = class { set src(_) {} };   // imaginile nu se încarcă în testul acesta
  globalThis.ResizeObserver = undefined;
  t.after(() => {
    globalThis.requestAnimationFrame = saved.raf;
    globalThis.window = saved.win;
    globalThis.Image = saved.image;
    globalThis.ResizeObserver = saved.ro;
    if (saved.ls) Object.defineProperty(globalThis, 'localStorage', saved.ls);
    else delete globalThis.localStorage;
  });
  // rulează cadrele în așteptare; o buclă care se reprogramează singură nu are voie să ruleze la infinit
  const flush = (max = 50) => {
    for (let i = 0; i < max && queue.length; i++) queue.shift()(performance.now());
    return queue.length;
  };
  return { queue, flush };
}

test('pornirea tablei nu aruncă eroarea „setting frame” când bucla de cadre rulează', (t) => {
  const { flush } = withBrowser(t);
  const catalog = loadRealCatalog();
  let board;
  assert.doesNotThrow(() => { board = new BoardView(fakeCanvas(), { catalog }); });
  assert.doesNotThrow(() => flush(), 'primul cadru, programat din resize() în constructor');
});

test('trezirea tablei după pornire reprogramează bucla legată și oprește repetările inutile', (t) => {
  const { flush } = withBrowser(t);
  const catalog = loadRealCatalog();
  const board = new BoardView(fakeCanvas(), { catalog });
  flush();
  assert.equal(board.frame, null, 'fără animații, bucla s-a oprit');
  assert.doesNotThrow(() => { board.wake(); board.setModel({ players: [] }); board.resize(); });
  assert.equal(flush(), 0, 'o singură trezire nu lasă cadre în urmă după ce nimic nu se mai mișcă');
});

test('tabla și teancurile statice se redesenează doar la schimbare, independent de pioni', (t) => {
  const { flush } = withBrowser(t);
  const canvas = fakeCanvas();
  const paper = fakeCanvas();
  paper.setAttribute = () => {};
  const printCtx = { canvas: paper, setTransform() {}, clearRect() {} };
  paper.getContext = () => printCtx;
  canvas.ownerDocument = { createElement: () => paper };
  canvas.before = node => assert.equal(node, paper);
  const board = new BoardView(canvas, { catalog: loadRealCatalog() });
  let prints = 0, stacks = 0, moving = 0;
  board.drawPrint = () => prints++;
  board.drawDecks = () => stacks++;
  board.drawPawns = () => moving++;
  flush();
  board.draw();
  board.draw();
  assert.deepEqual([prints, stacks, moving], [1, 1, 3]);
  board.zoom.scale = 1.5;
  board.draw();
  assert.deepEqual([prints, stacks], [2, 2]);
  board.model.drawKind = 'telex';
  board.draw();
  board.draw();
  assert.deepEqual([prints, stacks], [3, 4]);
  board.model.drawKind = null;
  board.draw();
  assert.deepEqual([prints, stacks], [4, 5]);
  canvas.clientWidth = 960;
  board.draw();
  assert.equal(prints, 5);
  assert.equal(paper.width, canvas.width);
  board.setTheme('modern');
  flush();
  assert.equal(prints, 6);
});

test('telefon: traseul încape integral, iar atingerea rămâne pe căsuța desenată', (t) => {
  withBrowser(t);
  const canvas = fakeCanvas();
  const board = new BoardView(canvas, { catalog: loadRealCatalog() });
  board.setModel({ compact: true, stretch: 'adaptive', tilt: false });
  for (const [w, h] of [[436, 279], [590, 331], [755, 275]]) {
    canvas.clientWidth = w;
    canvas.clientHeight = h;
    board.resize();
    const { bx, by, bw, bh } = board.layout;
    assert.ok(bx >= 0 && by >= 0 && bx + bw <= w && by + bh <= h);
    assert.ok(bw / bh <= board.catalog.boardAspect * 1.26 + 1e-9);
    board.catalog.positions.forEach(([fx, fy], i) => {
      const { x, y } = board.toScreen(fx, fy);
      assert.equal(board.tileAt(x, y), i);
    });
  }
});

test('telefon cu barele browserului vizibile: tabla ocupă înălțimea și toate căsuțele răspund', (t) => {
  withBrowser(t);
  const canvas = { ...fakeCanvas(), clientWidth: 435, clientHeight: 181 };
  const board = new BoardView(canvas, { catalog: loadRealCatalog() });
  board.setModel({ compact: true, stretch: 'adaptive', tilt: false });
  board.resize();
  const { bx, by, bw, bh } = board.layout;
  assert.equal(by, 0);
  assert.equal(bh, canvas.clientHeight);
  assert.ok(bw >= canvas.clientWidth * .9 && bx >= 0 && bx + bw <= canvas.clientWidth);
  assert.equal(board.catalog.positions.length, 37);
  board.catalog.positions.forEach(([fx, fy], i) => {
    const { x, y } = board.toScreen(fx, fy);
    assert.equal(board.tileAt(x, y), i);
  });
});

test('zoom 2× funcționează de la START și ține cont de marginile tablei', (t) => {
  withBrowser(t);
  const canvas = { ...fakeCanvas(), clientWidth: 760, clientHeight: 295 };
  const board = new BoardView(canvas, { catalog: loadRealCatalog() });
  board.setModel({ compact: true, stretch: 'adaptive', tilt: false, zoomPreset: 2, zoomNonce: 1, focusIndex: -1 });
  assert.equal(board.zoom.scale, 2);
  const start = board.toScreen(...board.catalog.startMarker);
  assert.ok(start.x >= 0 && start.x <= 760 && start.y >= 0 && start.y <= 295);
  const i = board.catalog.positions.findIndex(([x]) => x > .3 && x < .4);
  assert.ok(i >= 0);
  board.setModel({ focusIndex: i, zoomNonce: 2 });
  const point = board.toScreen(...board.catalog.positions[i]);
  assert.ok(Math.abs(point.x - 380) < .001);
  board.setModel({ zoomPreset: 1, zoomNonce: 3 });
  assert.deepEqual(board.zoom, { scale: 1, ox: 0, oy: 0 });
});

test('gestul cu două degete păstrează punctul de sub degete pe tabla decalată de comenzi', (t) => {
  withBrowser(t);
  const canvas = fakeCanvas();
  const handlers = {};
  canvas.addEventListener = (name, fn) => { handlers[name] = fn; };
  canvas.getBoundingClientRect = () => ({ left: 80, top: 38 });
  const board = new BoardView(canvas, { catalog: loadRealCatalog() });
  const anchor = board.fromScreen(400, 300);
  const finger = (pointerId, x) => ({ pointerId, clientX: x + 80, clientY: 300 + 38 });
  handlers.pointerdown(finger(1, 350));
  handlers.pointerdown(finger(2, 450));
  handlers.pointermove(finger(1, 300));
  handlers.pointermove(finger(2, 500));
  assert.equal(board.zoom.scale, 2);
  const after = board.fromScreen(400, 300);
  assert.ok(Math.hypot(after.fx - anchor.fx, after.fy - anchor.fy) < 1e-9);
});

test('zoom 2×: online rămâne pe locul meu, local schimbă doar între oameni', () => {
  const ana = { id: 'a' }, dan = { id: 'd' }, bot = { id: 'b', isBot: true };
  const players = [bot, ana, dan];
  assert.equal(zoomPlayer(players, dan, ana.id), ana);
  assert.equal(zoomPlayer(players, bot, dan.id), dan);
  assert.equal(zoomPlayer([bot, ana], bot, null), ana);
  assert.equal(zoomPlayer(players, dan, null, ana.id), dan);
  assert.equal(zoomPlayer(players, bot, null, dan.id), dan);
});

test('zoom 2× urmărește fiecare pas vizual, trecerea peste START și redimensionarea', (t) => {
  withBrowser(t);
  const canvas = { ...fakeCanvas(), clientWidth: 435, clientHeight: 181 };
  const board = new BoardView(canvas, { catalog: loadRealCatalog() });
  board.setModel({ compact: true, stretch: 'adaptive', tilt: false, zoomPreset: 2, zoomNonce: 1,
    players: [{ id: 'eu', position: -1, name: 'Ana', ownedProperties: {} },
      { id: 'bot', position: 21, name: 'Bot', ownedProperties: {} }],
    focusPlayerId: 'eu', activePlayerId: 'bot' });
  const pawn = board.anims.get('eu');
  const { positions, startMarker } = board.catalog;
  for (const [v, pos] of [[-1, startMarker], ...positions.map((point, i) => [i, point]), [37, positions[0]]]) {
    pawn.v = v;
    board.draw();
    const { x, y } = board.toScreen(...pos);
    assert.ok(x > 0 && x < canvas.clientWidth && y > 0 && y < canvas.clientHeight, 'poziția ' + v);
  }
  pawn.v = 4.5;
  const halfX = (positions[4][0] + positions[5][0]) / 2;
  board.draw();
  assert.ok(Math.abs(board.toScreen(halfX, 0).x - canvas.clientWidth / 2) < .001);
  const initial = { ...board.zoom };
  board.anims.get('bot').v = 32;
  board.draw();
  assert.deepEqual(board.zoom, initial);
  canvas.clientWidth = 598;
  canvas.clientHeight = 350;
  board.resize();
  assert.ok(Math.abs(board.toScreen(halfX, 0).x - canvas.clientWidth / 2) < .001);
  pawn.recallFlight = 1;
  board.draw();
  const start = board.toScreen(...startMarker);
  assert.ok(start.x >= 0 && start.x < canvas.clientWidth && start.y >= 0 && start.y < canvas.clientHeight);
  board.setModel({ zoomPreset: 1, zoomNonce: 2 });
  board.draw();
  assert.deepEqual(board.zoom, { scale: 1, ox: 0, oy: 0 });
});
