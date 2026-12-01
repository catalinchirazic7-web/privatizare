// Reparațiile P0 din audit: bucla tablei, salvări corupte, z-index, dublu-tap pe anexă, PWA, roboți.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { BoardView } from '../js/game/board.js';
import { GameScreen } from '../js/game/gameScreen.js';
import { storage } from '../js/storage.js';
import { buildCatalog } from '../js/core/model.js';
import { Game } from '../js/game/game.js';
import { botPrepayAmount } from '../js/core/botAI.js';
import { readData } from './helpers.mjs';

const read = (path) => fs.readFileSync(new URL('../' + path, import.meta.url), 'utf8');

function withRaf(t) {
  const frames = [];
  const previous = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => { frames.push(cb); return frames.length; };
  t.after(() => { globalThis.requestAnimationFrame = previous; });
  return frames;
}

function idleBoard() {
  const board = Object.create(BoardView.prototype);
  Object.assign(board, {
    canvas: { clientWidth: 800 }, model: { landedTile: null, drawKind: null }, anims: new Map(), pointers: new Map(),
    dieBusy: () => false, running: true, awakeUntil: 0, frame: null, draw() {}, onFrame() {},
  });
  board.loop = BoardView.prototype.loop.bind(board);
  return board;
}

test('tabla nu mai desenează când nimic nu se mișcă și repornește la cerere', (t) => {
  const frames = withRaf(t);
  const board = idleBoard();
  board.wake();
  board.wake();
  assert.equal(frames.length, 1, 'un singur cadru în așteptare');
  frames.shift()();
  assert.equal(frames.length, 0, 'fără animații, bucla se oprește');

  board.model.landedTile = 4;   // pulsul căsuței ține bucla vie
  board.wake();
  frames.shift()();
  assert.equal(frames.length, 1);
  board.model.landedTile = null;
  board.anims.set('p1', { moving: true });   // pion în mers
  frames.shift()();
  assert.equal(frames.length, 1);
  board.canvas.clientWidth = 0;   // ecranul de joc ascuns (meniu)
  frames.shift()();
  assert.equal(frames.length, 0);
});

test('dublu-tap pe anexă cumpără o singură anexă', () => {
  const screen = Object.create(GameScreen.prototype);
  const bought = [];
  screen.game = { buyNextAnnex: (id) => bought.push(id) };
  assert.equal(screen.buyAnnexTap('national_1'), true);
  assert.equal(screen.buyAnnexTap('national_1'), false);
  assert.deepEqual(bought, ['national_1']);
  screen.lastAnnexTap = performance.now() - 1000;   // un tap deliberat, mai târziu
  assert.equal(screen.buyAnnexTap('national_1'), true);
  assert.equal(bought.length, 2);
});

test('salvarea coruptă e ștearsă, fără să blocheze reluarea', (t) => {
  const store = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : delete globalThis.localStorage);

  const game = { restore() { throw new Error('ownedProperties lipsă'); } };
  assert.equal(storage.restoreGame(game), 'none');
  store.set('privatizare.partida', '{nu e JSON');
  assert.equal(storage.restoreGame(game), 'corrupt');
  assert.equal(store.has('privatizare.partida'), false);

  const g = new Game(buildCatalog(...['board', 'actions', 'cards', 'board_new', 'marea', 'national'].map((k) => readData(k + '.json'))));
  g.startGame([{ name: 'Ana', colorKey: 'ROSU' }, { name: 'Dan', colorKey: 'ALBASTRU' }], null, null, 1, 'national', false, false);
  storage.saveGame(g.snapshot(), null);
  assert.equal(storage.restoreGame(game), 'corrupt', 'restore care aruncă');
  assert.equal(store.has('privatizare.partida'), false);
  storage.saveGame(g.snapshot(), null);
  assert.equal(storage.restoreGame(new Game(g.catalog)), 'ok');
});

test('dialogurile stau deasupra butoanelor tablei și a bannerului de piață', () => {
  const css = read('css/style.css');
  const z = (selector) => Number(css.match(new RegExp(`${selector}\\s*\\{[^}]*?z-index:\\s*(\\d+)`))[1]);
  const modal = z('\\.modal-root');
  assert.ok(z('\\.board-controls') < modal);
  assert.ok(z('#market-banner') < modal);
});

test('PWA: tabla Marea în WebP, clipul de victorie la cerere, fără erori în cache-ul paginii', () => {
  const sw = read('service-worker.js');
  assert.match(sw, /'\.\/assets\/tabla-marea-privatizare\.webp'/);
  assert.doesNotMatch(sw, /tabla-marea-privatizare\.png/);
  assert.match(sw, /if \(res\.ok\) \{[^}]*c\.put\('\.\/index\.html'/);
  assert.match(read('index.html'), /id="win-video"[^>]*preload="none"/);
});

test('robotul rambursează anticipat doar surplusul peste rezervă', () => {
  assert.equal(botPrepayAmount({ money: 50000, stateBailoutDebt: 20000 }, 10000), 20000);
  assert.equal(botPrepayAmount({ money: 25000, stateBailoutDebt: 40000 }, 10000), 15000);
  assert.equal(botPrepayAmount({ money: 10500, stateBailoutDebt: 40000 }, 10000), 0, 'sub 1.000 nu merită');
  assert.equal(botPrepayAmount({ money: 10400, stateBailoutDebt: 400 }, 10000), 400, 'restul mic se stinge');
  assert.equal(botPrepayAmount({ money: 5000, stateBailoutDebt: 40000 }, 10000), 0);
  assert.equal(botPrepayAmount({ money: 90000, stateBailoutDebt: 0 }, 10000), 0);
});

test('robotul cu credit și bani în plus rambursează la finalul turei', () => {
  const g = new Game(buildCatalog(...['board', 'actions', 'cards', 'board_new', 'marea', 'national'].map((k) => readData(k + '.json'))), { rng: () => 0.99 });
  g.startGame([{ name: 'Robot', colorKey: 'ROSU', isBot: true }, { name: 'Dan', colorKey: 'ALBASTRU' }], null, null, 1, 'national', false, false);
  const bot = g.currentPlayer;
  bot.ownedProperties = { national_1: 3, national_2: 2 };
  bot.recentIncomes = Array(20).fill(4000);
  g.game.players[1].money = 100000;
  assert.ok(g.borrow(30000));
  const id = g.currentPlayer.id;
  const debt = g.currentPlayer.stateBailoutDebt;
  g.game.players[0].money += 200000;
  g.turnAwaitingEnd = true;
  const reserve = g.annexReserve(g.currentIndex);
  const before = g.game.players[0].money;
  const bank = g.game.bankMoney;
  g.botNextAction();
  const after = g.game.players.find((p) => p.id === id);
  const paid = Math.min(debt, before - reserve);
  assert.equal(after.stateBailoutDebt, debt - paid);
  assert.ok(after.money >= reserve);
  assert.equal(g.game.bankMoney, bank + paid);
});
