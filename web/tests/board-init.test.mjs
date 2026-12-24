// Regresie: BoardView trebuie să poată porni și să se „trezească” fără ca bucla de cadre să arunce
// „Cannot set properties of undefined (setting 'frame')” (bucla nelegată din prototip).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardView } from '../js/game/board.js';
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
