import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../js/game/game.js';
import { buildCatalog, TILE } from '../js/core/model.js';
import { SnapshotCodec } from '../js/online/protocol.js';
import { storage } from '../js/storage.js';
import { readData } from './helpers.mjs';

function game(layout = 'national', rng = () => 0.5) {
  const catalog = buildCatalog(...['board', 'actions', 'cards', 'board_new', 'marea', 'national'].map(k => readData(k + '.json')));
  const g = new Game(catalog, { rng });
  g.startGame([{ name: 'Ana', colorKey: 'ROSU' }, { name: 'Dan', colorKey: 'ALBASTRU' }], null, null, 1, layout, false, false);
  return g;
}

function rent(g, amount) {
  const [payer, owner] = g.game.players;
  const propertyId = Object.keys(g.catalog.actions)[0];
  owner.ownedProperties[propertyId] = 0;
  g.rentDue = { payerId: payer.id, ownerId: owner.id, propertyId, amount };
  g.payRent();
  return propertyId;
}

for (const layout of ['national', 'old', 'new', 'marea']) {
  test('Plata chiriei și statisticile pe tabla ' + layout, () => {
    const g = game(layout);
    const [payer, owner] = g.game.players;
    const bank = g.game.bankMoney;
    const id = rent(g, 805);
    const tax = layout === 'national' ? 81 : 0;
    assert.equal(g.game.players[0].money, payer.money - 805);
    assert.equal(g.game.players[1].money, owner.money + 805 - tax);
    assert.equal(g.game.bankMoney, bank);
    assert.equal(g.game.stats[id].collected, 805 - tax);
    if (tax) {
      assert.equal(g.game.jackpotPool, tax);
      assert.equal(g.game.stats[owner.id].collected, 724);
      assert.match(g.game.history.at(-1), /724 ECU.*81 ECU/);
    } else assert.equal(g.game.jackpotPool, undefined);
  });
}

for (const bankrupt of [false, true]) {
  test('Impozit pe chiria recuperată prin ' + (bankrupt ? 'faliment' : 'vânzare'), () => {
    const g = game();
    const [payer, owner] = g.game.players;
    payer.money = 245;
    if (!bankrupt) payer.ownedProperties.national_2 = 0;
    const id = rent(g, 800);
    assert.equal(g.game.jackpotPool, 0);
    const resumed = game();
    resumed.restore(SnapshotCodec.decode(SnapshotCodec.encode(g.snapshot())), null);
    if (!bankrupt) {
      resumed.settleDebt([]);
      assert.ok(resumed.debt);
      assert.equal(resumed.game.jackpotPool, 0);
    }
    resumed.settleDebt(bankrupt ? [] : [{ propertyId: 'national_2', annexIndex: null }]);
    const net = bankrupt ? 220 : 720;
    assert.equal(resumed.debt, null);
    assert.equal(resumed.game.players.find(p => p.id === owner.id).money, owner.money + net);
    assert.equal(resumed.game.stats[id].collected, net);
    assert.equal(resumed.game.stats[owner.id].collected, net);
    assert.equal(resumed.game.jackpotPool, bankrupt ? 25 : 80);
  });
}

test('Fiecare prag de la 10 la 18 înlocuiește exact cartonașul câștigător', () => {
  for (let target = 10; target <= 18; target++) {
    const g = game('national', () => (target - 10 + 0.5) / 9);
    g.game.jackpotPool = 202;
    g.currentPlayer.position = g.catalog.board.findIndex(t => t.type === TILE.BANK);
    assert.equal(g.game.jackpotTarget, target);
    for (let n = 1; n <= target; n++) {
      const before = g.game;
      const deck = g.engine.lotoDeck.snapshot();
      const result = g.engine.drawCard(before, 0, 'LOTO');
      g.game = result.state;
      if (n < target) {
        assert.notEqual(result.card.cardId, 'national-jackpot');
        assert.equal(g.game.bankDrawsCount, n);
        assert.equal(g.game.jackpotPool, 202);
      } else {
        assert.equal(result.card.cardId, 'national-jackpot');
        assert.equal(g.game.players[0].money, before.players[0].money + 151);
        assert.equal(g.game.bankMoney, before.bankMoney + 51);
        assert.equal(g.game.bankDrawsCount, 0);
        assert.equal(g.game.jackpotPool, 0);
        assert.equal(g.game.jackpotTarget, target);
        assert.deepEqual(g.engine.lotoDeck.snapshot(), deck);
      }
    }
  }
});

test('Fond gol la prag, reluare locală și sincronizare înainte și după dezvăluire', t => {
  const memory = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (k, v) => memory.set(k, v), getItem: k => memory.get(k),
  } });
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : delete globalThis.localStorage);
  const g = game();
  const bank = g.catalog.board.findIndex(t => t.type === TILE.BANK);
  g.currentPlayer.position = bank - 1;
  g.game.bankDrawsCount = g.game.jackpotTarget - 1;
  g.roll(1);
  g.drawCard();
  assert.notEqual(g.shownCard.cardId, 'national-jackpot');
  assert.equal(g.game.bankDrawsCount, g.game.jackpotTarget);
  g.dismissCard();
  rent(g, 800);
  g.pendingDraw = 'LOTO';
  storage.saveGame(g.snapshot(), null);
  const resumed = game();
  resumed.restore(storage.loadGame().snapshot, null);
  assert.deepEqual(resumed.activeDialog, g.activeDialog);
  assert.equal(resumed.activeDialog.type, 'DRAW');
  assert.equal(resumed.shownCard, null);
  assert.equal(resumed.game.jackpotPool, 80);
  resumed.drawCard();
  const guest = game();
  guest.applySnapshot(SnapshotCodec.decode(SnapshotCodec.encode(resumed.snapshot())));
  assert.deepEqual(guest.shownCard, resumed.shownCard);
  assert.equal(guest.shownCard.amount, 60);
  assert.equal(guest.game.jackpotPool, 0);
  assert.equal(guest.game.bankDrawsCount, 0);
  assert.equal(guest.game.jackpotTarget, resumed.game.jackpotTarget);
});
