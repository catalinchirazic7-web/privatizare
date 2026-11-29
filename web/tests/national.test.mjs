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

test('Toate cele 33 de proprietăți au prețuri valide și anexe progresive', () => {
  const { properties } = readData('national.json');
  const { actions, board } = catalog.national;
  assert.equal(properties.length, 33);
  assert.equal(new Set(properties.map(p => p.id)).size, 33);
  assert.deepEqual(new Set(board.filter(t => t.propertyId).map(t => t.propertyId)),
    new Set(properties.map(p => p.id)));
  for (const p of properties) {
    assert.ok(Number.isFinite(p.titlePrice) && p.titlePrice > 0, p.name);
    assert.ok(Number.isFinite(p.titleTax) && p.titleTax > 0, p.name);
    assert.ok(Array.isArray(p.anexe) && [2, 3].includes(p.anexe.length), p.name);
    let previousPrice = 0;
    let rent = p.titleTax;
    assert.equal(calculateRent(actions[p.id], 0), rent);
    for (const [i, annex] of p.anexe.entries()) {
      const label = p.name + ' · ' + annex.name;
      assert.ok(Number.isFinite(annex.price) && annex.price > previousPrice, label);
      assert.ok(Number.isFinite(annex.profit) && annex.profit > 0, label);
      rent += annex.profit;
      assert.equal(calculateRent(actions[p.id], i + 1), rent, label);
      previousPrice = annex.price;
    }
  }
});

test('Refuzul titlului liber virează chiria de bază o singură dată la Bancă', () => {
  const game = new Game(catalog);
  game.startGame(seats, 250000, null, 1, 'national');
  game.currentPlayer.position = 27;
  game.roll(1);
  const cash = game.currentPlayer.money;
  const bank = game.game.bankMoney;
  const prop = catalog.national.actions[game.offer.propertyId];
  game.refuseOffer();
  assert.equal(game.activeDialog.type, 'BANK_FEE');
  assert.equal(game.activeDialog.taxAmount, prop.titleTax);
  game.acknowledgeBankFee();
  game.acknowledgeBankFee();
  assert.equal(game.currentPlayer.money, cash - prop.titleTax);
  assert.equal(game.game.bankMoney, bank + prop.titleTax);
  assert.equal(game.currentPlayer.ownedProperties[prop.id], undefined);
});

test('Grila revizuită pentru Poiana Brașov și Azomureș', () => {
  const { national_9: poiana, national_16: azomures } = catalog.national.actions;
  assert.deepEqual(poiana.annexes.slice(1).map(a => a.price), [9000, 12000]);
  assert.deepEqual(azomures.annexes.slice(1).map(a => a.profit), [1300, 1600]);
  assert.equal(calculateRent(azomures, 2), 2950);
  assert.equal(calculateRent(azomures, 3), 4550);
});

test('bugetul inițial este identic cu Marea Privatizare la 2, 3 și 4 jucători', () => {
  const players = [...seats, { name: 'Ion', colorKey: 'VERDE' }, { name: 'Eva', colorKey: 'GALBEN' }];
  for (const count of [2, 3, 4]) {
    for (const budget of [null, 100000]) {
      const balances = layout => {
        const game = new Game(catalog);
        game.startGame(players.slice(0, count), budget, null, 1, layout);
        return [game.game.bankMoney, ...game.game.players.map(player => player.money)];
      };
      assert.deepEqual(balances('national'), balances('marea'));
    }
  }
});

test('titlu cumpărat de bot, anexă achitată și chirie actualizată după reluare', () => {
  const game = new Game(catalog);
  game.startGame(seats, 250000, null, 1, 'national', true);
  const buyer = game.currentPlayer;
  assert.equal(buyer.money, 250000);
  const sidex = catalog.national.actions.national_1;
  const afterTitle = buyer.money - sidex.titlePrice;
  const firstRent = sidex.titleTax + sidex.annexes[0].profit;
  buyer.isBot = true;
  buyer.position = 27;
  game.roll(1);
  game.botNextAction();
  assert.equal(game.currentPlayer.money, afterTitle);
  assert.equal(game.currentPlayer.ownedProperties.national_1, 0);
  game.buyNextAnnex('national_1');
  assert.equal(game.currentPlayer.ownedProperties.national_1, 1);
  assert.equal(game.currentPlayer.money, afterTitle - sidex.annexes[0].price);
  const resumed = new Game(catalog);
  resumed.restore(SnapshotCodec.decode(SnapshotCodec.encode(game.snapshot())), null);
  assert.equal(resumed.boardLayout, 'national');
  resumed.endTurn();
  if (resumed.handoverTo) resumed.acknowledgeHandover();
  resumed.currentPlayer.position = 27;
  const before = resumed.currentPlayer.money;
  const ownerBefore = resumed.game.players[0].money;
  resumed.roll(1);
  const net = firstRent - Math.round(firstRent * 0.10);
  assert.equal(resumed.lastRent.amount, net);
  assert.equal(resumed.currentPlayer.money, before - firstRent);
  assert.equal(resumed.game.players[0].money, ownerBefore + net);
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

test('TELEX național actualizează beneficiarul fără a modifica efectele fără proprietate', () => {
  const data = ['board', 'actions', 'cards', 'board_new', 'marea', 'national'].map(name => readData(name + '.json'));
  // O poziție specială fără propertyId nu poate deveni cheie pentru efectele de bancă.
  data[5].properties[0].index = catalog.national.board.findIndex(tile => tile.type === 'CASA');
  const c = buildCatalog(...data);
  for (const original of c.telex) {
    const card = c.national.telex.find(item => item.id === original.id || item.id === 'national_' + original.id);
    if (original.targetCompanyId && card !== original) {
      assert.equal(card.targetCompanyId, card.effects.find(effect => effect.propertyId).propertyId);
      assert.ok(c.national.actions[card.targetCompanyId]);
    }
    original.effects.forEach((effect, i) => {
      if (!effect.propertyId) assert.deepEqual(card.effects[i], effect);
    });
    if (original.effects.every(effect => !effect.propertyId)) assert.equal(card, original);
  }
});

test('Cele zece firme ajung la chiria finală după anexa a treia', () => {
  for (let i = 1; i <= 10; i++) {
    const prop = catalog.national.actions['national_' + i];
    assert.equal(prop.annexes.length, 3);
    assert.equal(nextAnnex(prop, 3), null);
    assert.equal(calculateRent(prop, 3), prop.annexes.reduce((rent, a) => rent + a.profit, prop.titleTax));
  }
});

test('Reluarea unei salvări vechi cu nivelul sau oferta 4 păstrează jocul funcțional', () => {
  const g = new Game(catalog);
  g.startGame(seats, null, null, 1, 'national');
  const s = g.snapshot();
  const player = s.state.players[0];
  player.ownedProperties = {national_1:4, national_2:3};
  player.paidPrices = {national_1:{0:5000,1:8600,2:12300,3:16200,4:20200}};
  s.offer = {playerId:player.id,propertyId:'national_2',annexIndex:4};
  s.turnAwaitingEnd = true;
  g.restore(s,null);
  assert.equal(g.offer,null);
  assert.equal(g.currentPlayer.ownedProperties.national_1,3);
  assert.equal(g.currentPlayer.paidPrices.national_1[4],undefined);
  assert.equal(g.currentPlayer.paidPrices.national_1[3],16200);
  assert.equal(g.currentPlayer.money,player.money);
  g.endTurn();
  assert.equal(g.currentIndex,1);
});
