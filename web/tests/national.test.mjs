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

test('33 de titluri naționale la pragurile aprobate și chiriile aprobate pe fiecare nivel și prețurile celor 90 de anexe', () => {
  const { actions, board } = catalog.national;
  const tiers = [[3,5000,3], [3,4500,3], [4,4000,3], [4,3500,3],
    [5,3000,3], [5,2500,3], [5,2000,2], [4,1000,2]];
  assert.equal(board.filter(tile => actions[tile.propertyId]).length, 33);
  assert.equal(Object.values(actions).flatMap(prop => prop.annexes).length, 90);
  const finals = new Set();
  let id = 1;
  for (const [count, title, levels] of tiers) {
    const rentsByLevel = Array.from({length: levels + 1}, () => new Set());
    const costsByLevel = Array.from({length: levels}, () => new Set());
    for (let i = 0; i < count; i++) {
      const prop = actions[`national_${id++}`];
      assert.equal(prop.titlePrice, title);
      assert.ok(prop.history);
      assert.equal(prop.annexes.length, levels);
      assert.equal(nextAnnex(prop, 0), prop.annexes[0]);
      rentsByLevel[0].add(prop.titleTax);
      const minStep = {1000:1500, 2000:1500, 2500:1800, 3000:2000, 3500:2300, 4000:2500, 4500:2500, 5000:3000}[title];
      let lastCost = title;
      for (const annex of prop.annexes) {
        const step = annex.price - lastCost;
        assert.ok(step >= minStep && step <= minStep + 1000, prop.name);
        assert.equal(annex.price % 100, 0);
        assert.ok(annex.profit > 0);
        lastCost = annex.price;
        costsByLevel[annex.index - 1].add(annex.price);
        rentsByLevel[annex.index].add(calculateRent(prop, annex.index));
      }
      finals.add(calculateRent(prop, levels));
    }
    for (const values of [...rentsByLevel, ...costsByLevel]) assert.equal(values.size, count);
  }
  assert.equal(finals.size, 33);
  assert.equal(Math.min(...finals), 2000);
  assert.equal(Math.max(...finals), 8000);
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
  buyer.isBot = true;
  buyer.position = 27;
  game.roll(1);
  game.botNextAction();
  assert.equal(game.currentPlayer.money, 245000);
  assert.equal(game.currentPlayer.ownedProperties.national_1, 0);
  game.buyNextAnnex('national_1');
  assert.equal(game.currentPlayer.ownedProperties.national_1, 1);
  assert.equal(game.currentPlayer.money, 236400);
  const resumed = new Game(catalog);
  resumed.restore(SnapshotCodec.decode(SnapshotCodec.encode(game.snapshot())), null);
  assert.equal(resumed.boardLayout, 'national');
  resumed.endTurn();
  if (resumed.handoverTo) resumed.acknowledgeHandover();
  resumed.currentPlayer.position = 27;
  const before = resumed.currentPlayer.money;
  const ownerBefore = resumed.game.players[0].money;
  resumed.roll(1);
  assert.equal(resumed.lastRent.amount, 2200);
  assert.equal(resumed.currentPlayer.money, before - 2200);
  assert.equal(resumed.game.players[0].money, ownerBefore + 2200);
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
  const finals = [8000,7650,7350,6950,7700,7200,6500,6600,5950,6850];
  finals.forEach((rent, i) => {
    const prop = catalog.national.actions['national_' + (i + 1)];
    assert.equal(nextAnnex(prop,3), null);
    assert.equal(calculateRent(prop,3), rent);
  });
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
