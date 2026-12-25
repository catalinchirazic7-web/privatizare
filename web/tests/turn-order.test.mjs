import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../js/game/game.js';
import { OrderView } from '../js/game/orderView.js';
import { drawStatus, newDraw, recordRoll } from '../js/core/turnOrder.js';
import { buildCatalog } from '../js/core/model.js';
import { OnlineController } from '../js/online/controller.js';
import { EV, IntentCodec, SnapshotCodec } from '../js/online/protocol.js';
import { MemoryBackend, MemoryDb } from './memoryBackend.mjs';
import { readData } from './helpers.mjs';

const catalog = buildCatalog(...['board', 'actions', 'cards', 'board_new', 'marea', 'national']
  .map(k => readData(k + '.json')));
const seats = ['ROSU', 'ALBASTRU', 'GALBEN', 'MOV'].map((colorKey, i) => ({ name: 'Om ' + i, colorKey }));
const setup = { drawOrder: true };

function draw(values, count, turns, expected) {
  let draw = newDraw(count);
  const seen = [];
  for (const value of values) {
    const { pending, serial } = drawStatus(draw);
    assert.equal(serial, seen.length);
    seen.push(pending.next);
    draw = recordRoll(draw, pending.next, value);
  }
  assert.deepEqual(seen, turns);
  assert.equal(drawStatus(draw).pending, null);
  assert.deepEqual(drawStatus(draw).order, expected);
}

test('doar cei la egalitate rearuncă, fără să depășească locul deja câștigat', () => {
  draw([5, 3, 3, 2, 1, 6], 4, [0,1,2,3,1,2], [0,2,1,3]);
  draw([2, 2, 1, 1, 6, 6, 2, 4, 3, 5], 4, [0,1,2,3,0,1,0,1,2,3], [1,0,3,2]);
  draw([4, 4, 4, 3, 2, 3, 1, 5], 3, [0,1,2,0,1,2,0,2], [2,0,1]);
  draw([6,6,6,6, 1,4,4,4, 2,2,2, 3,6,2], 4, [0,1,2,3,0,1,2,3,1,2,3,1,2,3], [2,1,3,0]);
  draw([3,3,2,2,1,6], 2, [0,1,0,1,0,1], [1,0]);
});

test('toate cele 1.296 de combinații inițiale pentru patru participanți', () => {
  for (let n = 0; n < 6 ** 4; n++) {
    const values = seats.map((_, i) => Math.floor(n / 6 ** i) % 6 + 1);
    let draw = newDraw(4);
    for (let i = 0; i < 4; i++) draw = recordRoll(draw, i, values[i]);
    let status = drawStatus(draw);
    while (status.pending) {
      const { next, seats: tied, round } = status.pending;
      assert.equal(round, 1);
      assert.ok(tied.length > 1 && tied.every(i => values[i] === values[next]));
      draw = recordRoll(draw, next, next + 1);
      status = drawStatus(draw);
    }
    assert.deepEqual(status.order, [0,1,2,3].sort((a,b) => values[b] - values[a] || b - a));
  }
});

for (const layout of ['new', 'marea', 'national']) {
  test('un singur zar pentru ordine, pionii și banii rămân la START pe ' + layout, () => {
    const g = new Game(catalog);
    g.startGame(seats, 50000, 30, 2, layout, true, true, setup);
    const before = structuredClone(g.game);
    assert.equal(g.deadlineMs, null);
    assert.equal(g.timeLeftMs(), 1800000);
    assert.equal(g.finishOrder(), false);
    assert.equal(g.activeDialog.type, 'ORDER');
    g.roll([6,6]);
    assert.deepEqual(g.lastDice, []);
    assert.deepEqual(g.game, before);
    for (const bad of [0, 7, 1.5, '5']) assert.equal(g.rollForOrder(bad), false);
    for (const value of [3,6,3,1,4,5]) assert.ok(g.rollForOrder(value));
    assert.deepEqual(g.game, before);
    assert.equal(g.rollForOrder(6), false);
    assert.equal(g.currentPlayer.id, 'p1');
    assert.ok(g.finishOrder());
    assert.equal(g.finishOrder(), false);
    assert.ok(g.deadlineMs > Date.now());
    assert.deepEqual(g.game.players, [1,2,0,3].map(i => before.players[i]));
    assert.equal(g.activeDialog, null);
    assert.equal(g.game.turn, 1);
    assert.equal(g.rapidMode, true);
    assert.equal(g.diceCount, 2);
    assert.match(g.game.history.at(-1), /Om 1.*Om 2.*Om 0.*Om 3/);
    g.roll([1,2]);
    assert.equal(g.currentPlayer.position, 2);
    g.acceptOffer();
    g.endTurn();
    assert.equal(g.currentPlayer.id, 'p2');
  });
}

test('salvarea în mijlocul departajării nu repetă aruncările și nu consumă timp', () => {
  const g = new Game(catalog);
  g.startGame(seats.slice(0, 3), null, 30, 1, 'new', false, false, setup);
  for (const v of [3,1,3,4]) g.rollForOrder(v);
  const restored = new Game(catalog);
  restored.restore(SnapshotCodec.decode(SnapshotCodec.encode(g.snapshot())), g.timeLeftMs());
  assert.equal(restored.currentPlayer.id, 'p2');
  assert.equal(restored.deadlineMs, null);
  assert.deepEqual(restored.orderDraw, g.orderDraw);
  restored.rollForOrder(5);
  assert.ok(restored.finishOrder());
  assert.equal(restored.currentPlayer.id, 'p2');
  assert.equal(restored.timeLeftMs() > 1799000, true);
  const next = new Game(catalog);
  next.restore(SnapshotCodec.decode(SnapshotCodec.encode(restored.snapshot())), restored.timeLeftMs());
  assert.equal(next.orderDraw, null);
  assert.equal(next.currentPlayer.id, 'p2');
  assert.deepEqual(next.game.players.map(p => p.id), ['p2','p0','p1']);
});

test('o cameră online nu păstrează timpul rămas de la o tragere locală', () => {
  const local = new Game(catalog);
  local.startGame(seats.slice(0, 2), null, 30, 1, 'new', false, false, setup);
  const online = new Game(catalog);
  online.startGame(seats.slice(0, 2), null, null, 1, 'new', false, false, setup);
  local.applySnapshot(online.snapshot());
  assert.equal(local.timeLeftMs(), null);
  local.rollForOrder(6);
  local.rollForOrder(4);
  assert.ok(local.finishOrder());
  assert.equal(local.timeLeftMs(), null);
});

test('robotul ușor și cel avansat trag un singur zar cinstit fără avantaj sau rearuncare', () => {
  const g = new Game(catalog, { botDie: () => assert.fail('zar de mutare') });
  g.startGame([seats[0], { ...seats[1], isBot: true, easy: true },
    { ...seats[2], isBot: true, catalin: true }], null, null, 2, 'new', false, true, setup);
  const randoms = [.99, 0];
  g.rng = () => randoms.shift();
  g.rollForOrder(3);
  assert.ok(g.botNextAction());
  assert.ok(g.botNextAction());
  assert.deepEqual(g.orderDraw.scores, [[3],[6],[1]]);
  assert.equal(g.hasBotAction, false);
  assert.ok(g.finishOrder());
  assert.equal(g.hasBotAction, true);
  assert.equal(g.currentPlayer.id, 'p1');
});

async function room(dice) {
  const db = new MemoryDb();
  const client = () => new OnlineController(new MemoryBackend(db), new Game(catalog),
    { newCode: () => 'ABCD', hostDie: () => dice.shift(), hostGraceMs: 0 });
  const a = client(), b = client(), c = client();
  await a.createRoom('Ana', 'ROSU', 'dice2');
  await b.joinRoom('ABCD', 'Dan', 'ALBASTRU');
  await c.joinRoom('ABCD', 'Eva', 'MOV');
  await a.startMatch();
  return { db, a, b, c };
}

test('online: oaspetele poate câștiga la departajare, gazda controlează valorile', async () => {
  const dice = [6, 6, 2, 5, 4, 3];
  const { a, b, c } = await room(dice);
  assert.equal(b.game.rollForOrder(), false);
  assert.equal(c.game.finishOrder(), false);
  a.game.rollForOrder(1);
  assert.equal(b.game.rollForOrder(2), true);
  assert.equal(c.game.rollForOrder(1), true);
  const stale = IntentCodec.encode({t: EV.ORDER, playerId: 'p1', serial: 1});
  assert.equal(a.onIntent(stale, 'duplicate', b.backend.uid), false);
  assert.equal(a.onIntent(IntentCodec.encode({t: EV.ROLL, playerId: 'p1', value: 6}), 'early', b.backend.uid), false);
  assert.equal(a.onIntent(IntentCodec.encode({t: EV.ORDER, playerId: 'p1', serial: 3}), 'wrong', c.backend.uid), false);
  assert.ok(b.game.rollForOrder());
  assert.ok(c.game.rollForOrder());
  for (const client of [a,b,c]) {
    assert.deepEqual(client.game.orderDraw.scores, [[1],[6,2],[6,5]]);
    assert.equal(client.game.currentPlayer.id, 'p2');
  }
  assert.ok(a.game.finishOrder());
  assert.equal(a.onIntent(stale, 'late', b.backend.uid), false);
  c.game.roll([1,1]);
  for (const client of [a,b,c]) {
    assert.deepEqual(client.game.game.players.map(p => p.id), ['p2','p1','p0']);
    assert.deepEqual(client.game.lastDice, [4,3]);
    assert.equal(client.game.currentPlayer.position, 6);
  }
  assert.equal(dice.length, 0);
});

test('gazda se schimbă în timpul tragerii, locul ei devine robot și departajarea continuă', async () => {
  const { a, b, c } = await room([2]);
  a.game.rollForOrder(5);
  await a.leave();
  assert.ok(b.isHost);
  assert.equal(b.game.currentPlayer.id, 'p1');
  b.game.rollForOrder(5);
  c.game.rollForOrder();
  assert.ok(b.game.hasBotAction);
  b.game.rng = () => 0;
  b.game.botNextAction();
  b.game.rollForOrder(3);
  assert.ok(b.game.finishOrder());
  assert.deepEqual(c.game.game.players.map(p => p.id), ['p1','p0','p2']);
  assert.ok(c.game.game.players[1].isBot);
});

test('zarul rămâne pe ultimul rezultat chiar dacă altcineva începe sau urmează să arunce', t => {
  const previous = { document: globalThis.document, Node: globalThis.Node };
  class Element {
    style = { setProperty() {} };
    classList = { toggle() {}, add: cls => { this.highlight = cls; } };
    children = [];
    setAttribute(key, value) { this[key] = value; }
    append(child) { this.children.push(child); }
    get lastElementChild() { return this.children.at(-1); }
  }
  globalThis.Node = Element;
  globalThis.document = { createElement: () => new Element() };
  t.after(() => Object.assign(globalThis, previous));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const game = new Game(catalog);
  game.startGame(seats, null, null, 1, 'new', false, false, setup);
  const view = Object.assign(Object.create(OrderView.prototype), {
    game, root: new Element(), phase: {}, name: {}, hint: {}, caption: {}, action: { focus() {} },
    die: { root: new Element(), setFace(value) { this.value = value; }, stopRolling(value) { this.value = value; } },
  });
  // Leagă rezultatul de locul inițial al jucătorului, inclusiv după resortarea listei.
  for (const [seat, value] of [[0,6],[1,4],[2,4],[3,1],[1,5],[2,5],[1,3],[2,2]]) {
    assert.ok(game.rollForOrder(value));
    for (const busy of [true, false]) { // oprirea zarului și restaurarea fără animație
      view.rows = new Element();
      view.die.busy = busy;
      view.showTurn();
      assert.equal(view.die.value, value);
      assert.equal(view.name.textContent, seats[seat].name);
      const marked = view.rows.children.flatMap(row => row.lastElementChild.children
        .filter(cell => cell.highlight === 'is-latest').map(cell => [row.title, cell.textContent]));
      assert.deepEqual(marked, [[seats[seat].name, value]]);
    }
  }
  assert.equal(view.caption.textContent, 'Începe Om 0');
  assert.equal(view.die.value, 2);
});
