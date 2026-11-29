import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog } from '../js/core/model.js';
import { nextAnnex, calculateRent } from '../js/core/actions.js';
import { Game } from '../js/game/game.js';
import { OnlineController } from '../js/online/controller.js';
import { SnapshotCodec } from '../js/online/protocol.js';
import { MemoryDb, MemoryBackend } from './memoryBackend.mjs';
import { readData } from './helpers.mjs';

const catalog = buildCatalog(...['board', 'actions', 'cards', 'board_new', 'marea', 'national']
  .map(name => readData(name + '.json')));
const seats = [{ name: 'Ana', colorKey: 'ROSU' }, { name: 'Dan', colorKey: 'ALBASTRU' }];

test('33 de titluri naționale la pragurile aprobate și chiriile aprobate pe fiecare nivel și prețurile celor 100 de anexe', () => {
  const { actions, board } = catalog.national;
  const rents = {
    5000: [800, 2250, 4500],
    6000: [1000, 2750, 5750],
    7000: [1200, 3000, 4750, 7000],
    8000: [1400, 3250, 5500, 8500],
    9000: [1600, 3750, 6250, 10000],
    10000: [1800, 4000, 6500, 9000, 12000],
    11000: [2100, 4250, 7000, 10000, 14000],
    12000: [2400, 4750, 7500, 11000, 15600],
  };
  const prices = [[12000, 3], [11000, 3], [10000, 4], [9000, 4], [8000, 5], [7000, 5], [6000, 5], [5000, 4]]
    .flatMap(([price, count]) => Array(count).fill(price * 0.8));
  assert.deepEqual(Object.values(actions).map(prop => prop.titlePrice), prices);
  assert.equal(board.filter(tile => actions[tile.propertyId]).length, 33);
  assert.equal(Object.values(actions).flatMap(prop => prop.annexes).length, 100);
  const rentCuts = {
    national_5: 15,
    national_6: 20,
    national_8: 25,
    national_12: 30,
    national_15: 25,
    national_18: 15,
    national_19: 20,
    national_20: 25,
    national_21: 20,
    national_23: 15,
    national_24: 30,
    national_32: 15,
  };
  const round50 = value => Math.round(value / 50) * 50;
  const reduced = previous => round50(previous * 7 / 10);
  for (const prop of Object.values(actions)) {
    assert.ok(prop.history);
    assert.ok(Number.isInteger(prop.premiumPercent) && prop.premiumPercent >= 15 && prop.premiumPercent <= 30);
    const adjusted = value => Math.round(value * (100 + prop.premiumPercent) / 100);
    const originalTitle = prop.titlePrice * 5 / 4;
    const rentAt = level => {
      const previous = reduced(round50(adjusted(rents[originalTitle][level]) * (100 - (rentCuts[prop.id] ?? 0)) / 100));
      return originalTitle >= 10000 ? round50(previous * 0.8) : previous;
    };
    assert.equal(calculateRent(prop, 0), rentAt(0));
    assert.equal(prop.annexes.length + 1, rents[originalTitle].length);
    assert.equal(nextAnnex(prop, 0), prop.annexes[0]);
    for (const annex of prop.annexes) {
      assert.ok(annex.name);
      assert.ok(annex.price >= prop.titlePrice);
      const previousPrice = reduced(round50(adjusted(originalTitle * [130, 150, 180, 210][annex.index - 1] / 100)));
      assert.equal(annex.price, round50(previousPrice * 0.8));
      assert.equal(calculateRent(prop, annex.index), rentAt(annex.index));
    }
  }
});

test('plafon, titlu cumpărat de bot, anexă achitată și chirie actualizată după reluare', () => {
  const game = new Game(catalog);
  game.startGame(seats, 350000, null, 1, 'national', true);
  const buyer = game.currentPlayer;
  assert.equal(buyer.money, 200000);
  buyer.isBot = true;
  buyer.position = 27;
  game.roll(1);
  game.botNextAction();
  assert.equal(game.currentPlayer.money, 190400);
  assert.equal(game.currentPlayer.ownedProperties.national_1, 0);
  game.buyNextAnnex('national_1');
  assert.equal(game.currentPlayer.ownedProperties.national_1, 1);
  assert.equal(game.currentPlayer.money, 179050);
  const resumed = new Game(catalog);
  resumed.restore(SnapshotCodec.decode(SnapshotCodec.encode(game.snapshot())), null);
  assert.equal(resumed.boardLayout, 'national');
  resumed.endTurn();
  if (resumed.handoverTo) resumed.acknowledgeHandover();
  resumed.currentPlayer.position = 27;
  const before = resumed.currentPlayer.money;
  const ownerBefore = resumed.game.players[0].money;
  resumed.roll(1);
  assert.equal(resumed.lastRent.amount, 3500);
  assert.equal(resumed.currentPlayer.money, before - 3500);
  assert.equal(resumed.game.players[0].money, ownerBefore + 3500);
});

for (const [mode, dice, rapid] of [['national', 1, false], ['nationalRapid', 1, true], ['nationalDice2', 2, false]]) {
  test('sincronizare gazdă și oaspete: ' + mode, async () => {
    const db = new MemoryDb();
    const host = new OnlineController(new MemoryBackend(db), new Game(catalog), { newCode: () => 'WXYZ', boardLayout: 'national' });
    const guest = new OnlineController(new MemoryBackend(db), new Game(catalog), {});
    await host.createRoom('Ana', 'ROSU', mode);
    await guest.joinRoom('WXYZ', 'Dan', 'ALBASTRU');
    assert.equal(guest.roomKey('WXYZ'), 'PN-WXYZ');
    await host.startMatch();
    for (const { game } of [host, guest]) {
      assert.equal(game.boardLayout, 'national');
      assert.equal(game.diceCount, dice);
      assert.equal(game.rapidMode, rapid);
      assert.equal(game.catalog.actions.national_3.name, 'Bancorex București');
    }
  });
}
