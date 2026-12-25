import { test } from 'node:test';
import assert from 'node:assert/strict';
import { telexValue, telexResult, CardOutcome } from '../js/core/cards.js';
import { botDecideBuy, botLiquidationSales, utilityScore } from '../js/core/botAI.js';
import { Game } from '../js/game/game.js';
import { buildCatalog, TILE } from '../js/core/model.js';
import { linksToPortfolio, marketCards, startAdjustment } from '../js/core/market.js';
import { calculateRent, componentSaleValue } from '../js/core/actions.js';
import { OnlineController } from '../js/online/controller.js';
import { SnapshotCodec } from '../js/online/protocol.js';
import { MemoryDb, MemoryBackend, drawInSeatOrder } from './memoryBackend.mjs';
import { readData } from './helpers.mjs';

const catalog = buildCatalog(...['board','actions','cards','board_new','marea','national'].map(k => readData(k+'.json')));
const adjusted = (base, percent) => Math.round(base * (100 + percent) / 1000) * 10;
const seats = [{name:'Ana',colorKey:'ROSU'},{name:'Dan',colorKey:'ALBASTRU'}];
function game(layout = 'national', enabled = true) {
  const g = new Game(catalog, {rng: () => 0.5});
  g.startGame(seats, null, null, 1, layout, false, enabled);
  return g;
}
test('Distribuții exacte la START, cu sau fără legătură industrială', () => {
  for (const integrated of [false,true]) {
    const g = game();
    if (integrated) g.currentPlayer.ownedProperties = {national_33:0,national_1:0};
    const counts = {};
    for (let i=0; i<100; i++) {
      const tx = {players:structuredClone(g.game.players), market:g.game.market, engine:g.engine, events:[]};
      startAdjustment(tx, 0, false, () => (i+0.5)/100);
      const rate = tx.players[0].rataInflatieJucator;
      counts[rate] = (counts[rate] ?? 0) + 1;
      assert.equal(tx.players[1].rataInflatieJucator,0);
    }
    assert.deepEqual(counts, integrated ? {'-4':15,'-3':20,'-2':25,'-1':20,0:15,1:5} : {'-1':10,1:20,2:30,3:25,4:15});
  }
  const actions = catalog.national.actions;
  for (const [from,to] of [[1,33],[33,1]]) assert.ok(linksToPortfolio({ownedProperties:{['national_'+from]:0}},actions,actions['national_'+to]));
});

test('Două rechemări personale, întrerupte doar de o tură plătită', () => {
  const g = game();
  const recall = g.catalog.board.findIndex(t => t.type === TILE.RECHEMAT);
  const run = (idx, position, byCard=false) => {
    g.game.players[idx].position = position;
    g.game = (byCard ? g.engine.moveBy(g.game, idx, 1) : g.engine.playTurn(g.game,idx,[1])).state;
  };
  const cash = g.currentPlayer.money;
  run(0,recall-1);
  run(1,recall-1);
  assert.equal(g.game.market.serial,0);
  run(0,recall-1);
  assert.equal(g.currentPlayer.money,cash);
  assert.equal(g.currentPlayer.rataInflatieJucator,2);
  assert.equal(g.game.players[1].rataInflatieJucator,0);
  run(0,recall-1);
  run(0,g.catalog.board.length-1,true);
  assert.equal(g.currentPlayer.money,cash+3000);
  assert.equal(g.currentPlayer.rataInflatieJucator,4);
  run(0,recall-1);
  assert.equal(g.game.market.serial,2);
  g.game = g.engine.moveBy(g.game,0,-1).state;
  assert.equal(g.game.market.serial,2);
});

test('Achiziție, sinergie, modernizare, cotație personală și răscumpărare pe componente', () => {
  const g = game();
  const buy = (id, level=0) => {
    const option = level ? {type:'ANNEX',annex:g.catalog.actions[id].annexes[level-1]} : {type:'TITLE'};
    g.game = g.engine.applyBuy(g.game,{propertyId:id,playerId:g.currentPlayer.id,option});
  };
  buy('national_1');
  assert.equal(g.currentPlayer.rataInflatieJucator,0);
  g.currentPlayer.rataInflatieJucator = -7;
  buy('national_33');
  assert.equal(g.currentPlayer.rataInflatieJucator,-9);
  const fieni = g.catalog.actions.national_33;
  const [first, second] = fieni.annexes;
  const receipts = {0: adjusted(fieni.titlePrice, -7), 1: adjusted(first.price, -9), 2: adjusted(second.price, 20)};
  assert.equal(g.priceFor(fieni,1),receipts[1]);
  assert.equal(g.priceFor(fieni,1,g.game.players[1]),first.price);
  buy(fieni.id,1);
  g.currentPlayer.rataInflatieJucator = 20;
  buy(fieni.id,2);
  assert.equal(g.currentPlayer.rataInflatieJucator,18);
  assert.equal(calculateRent(fieni,2),fieni.titleTax + first.profit + second.profit);
  const restored = new Game(catalog);
  restored.restore(SnapshotCodec.decode(SnapshotCodec.encode(g.snapshot())),null);
  assert.deepEqual(restored.currentPlayer.paidPrices[fieni.id],receipts);
  assert.equal(componentSaleValue(fieni,2,restored.currentPlayer),Math.round(second.price * 0.8));
  const debt = {debtorId:g.currentPlayer.id,amount:1,creditorId:null,reason:'taxă'};
  const cash = g.currentPlayer.money;
  g.game = g.engine.settleDebt(g.game,debt,[{propertyId:fieni.id}]).state;
  assert.equal(g.currentPlayer.money,cash + Math.round(receipts[0]*0.8) + Math.round(receipts[1]*0.8) + Math.round(second.price*0.8) - 1);
  assert.equal(g.currentPlayer.rataInflatieJucator,20);
  assert.equal(g.game.players[1].rataInflatieJucator,0);
});

test('Cele trei TELEX personale respectă limitele și opțiunea națională', () => {
  for (const [i,delta] of [-5,-4,5].entries()) {
    const g = game();
    const pull = () => {
      g.engine.telexDeck.pile = [marketCards[i]];
      g.game = g.engine.drawCard(g.game,1,'TELEX').state;
    };
    pull();
    assert.equal(g.game.players[1].rataInflatieJucator,delta);
    g.game.players[1].rataInflatieJucator = delta < 0 ? -14 : 29;
    pull();
    assert.equal(g.game.players[1].rataInflatieJucator,delta < 0 ? -15 : 30);
    assert.equal(g.currentPlayer.rataInflatieJucator,0);
    assert.ok(g.game.history.includes(g.game.market.notices.at(-1).text));
  }
  for (const [layout,enabled] of [['national',false],['marea',true],['old',true]]) {
    const g = game(layout,enabled);
    assert.ok(!g.game.market);
    assert.ok(g.catalog.telex.every(card => !card.id.startsWith('national_market')));
  }
});

test('Oaspetele primește rata, prețurile și aceeași notificare ca gazda', async () => {
  const db = new MemoryDb();
  const host = new OnlineController(new MemoryBackend(db),game(),{newCode:()=>'WXYZ',boardLayout:'national'});
  const guest = new OnlineController(new MemoryBackend(db),game(),{});
  await host.createRoom('Ana','ROSU','national');
  await guest.joinRoom('WXYZ','Dan','ALBASTRU');
  await host.startMatch();
  drawInSeatOrder(host);
  host.game.currentPlayer.position = host.game.catalog.board.length-1;
  host.game.roll(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(guest.game.currentPlayer.rataInflatieJucator,2);
  assert.deepEqual(guest.game.game.market,host.game.game.market);
  assert.equal(guest.game.priceFor(guest.game.catalog.actions.national_1,0),adjusted(guest.game.catalog.actions.national_1.titlePrice, 2));
  assert.equal(guest.game.game.players[1].rataInflatieJucator,0);
});

test('Achiziția rapidă a oaspetelui aplică aceeași rată tuturor anexelor și bonusul doar la final', async () => {
  const db = new MemoryDb();
  const host = new OnlineController(new MemoryBackend(db),game(),{newCode:()=>'WXYZ',boardLayout:'national'});
  const guest = new OnlineController(new MemoryBackend(db),game(),{});
  await host.createRoom('Ana','ROSU','nationalRapid');
  await guest.joinRoom('WXYZ','Dan','ALBASTRU');
  await host.startMatch();
  drawInSeatOrder(host);
  const h = host.game;
  h.currentIndex = 1;
  const id = 'national_33';
  h.currentPlayer.ownedProperties[id] = 0;
  h.currentPlayer.rataInflatieJucator = -10;
  h.currentPlayer.position = h.tileOf(id)-1;
  h.roll(1);
  const cash = h.currentPlayer.money;
  assert.ok(guest.game.buyAnnexes(2));
  await new Promise(resolve=>setImmediate(resolve));
  const [first, second] = h.catalog.actions[id].annexes.map(a => adjusted(a.price, -10));
  assert.equal(h.currentPlayer.money,cash-first-second);
  assert.deepEqual(h.currentPlayer.paidPrices[id],{1:first,2:second});
  assert.equal(guest.game.currentPlayer.rataInflatieJucator,-12);
  assert.equal(guest.game.currentPlayer.ownedProperties[id],2);
});

test('Un titlu necunoscut și un tiraj exact 1 folosesc ultimul prag al distribuției', () => {
  for (const [owned, expected] of [[{}, 4], [{national_1: 0, national_33: 0}, 1]]) {
    const g = game();
    g.currentPlayer.ownedProperties = { obsolete: 0, ...owned };
    const tx = {players: g.game.players, market: g.game.market, engine: g.engine, events: []};
    startAdjustment(tx, 0, false, () => 1);
    assert.equal(g.currentPlayer.rataInflatieJucator, expected);
  }
});

test('TELEX de piață are sens economic și scor pentru robot, fără plată în ECU', () => {
  for (const card of marketCards) {
    const delta = card.effects[0].delta;
    assert.deepEqual(telexResult(card.effects), {
      outcome: delta < 0 ? CardOutcome.GAIN : CardOutcome.LOSS, amount: null,
    });
    assert.equal(telexValue(card), -delta);
  }
});

for (const [rate, affordable] of [[10, false], [-10, true]]) {
  test(`Oferta reală la rata ${rate}% decide dacă robotul poate cumpăra titlul`, () => {
    const g = game();
    const propertyId = 'national_1';
    g.currentPlayer.position = g.tileOf(propertyId) - 1;
    const price = adjusted(g.catalog.actions[propertyId].titlePrice, rate);
    const cash = affordable ? price : price - 1;
    g.currentPlayer.money = cash;
    g.currentPlayer.rataInflatieJucator = rate;
    g.roll(1);
    const { option } = g.offer;
    const args = { state: g.game, botIdx: 0, board: g.catalog.board, actions: g.catalog.actions, propertyId, option };
    assert.equal(option.price, price);
    assert.equal(botDecideBuy(args), affordable);
    assert.equal(utilityScore(args).hardReject, !affordable);
    if (affordable) {
      g.acceptOffer();
      assert.equal(g.currentPlayer.money, cash - price);
      assert.equal(g.currentPlayer.ownedProperties[propertyId], 0);
    }
  });
}

test('Greva temporară nu schimbă ordinea lichidării proprietăților', () => {
  const g = game('national', false);
  const actions = { ...g.catalog.actions };
  actions.national_1 = { ...actions.national_1, branch:'transport', titlePrice:5000, titleTax:2000 };
  actions.national_2 = { ...actions.national_2, branch:'servicii', titlePrice:5000, titleTax:100 };
  g.currentPlayer.ownedProperties = { national_1:0, national_2:0 };
  g.currentPlayer.money = 0;
  const sales = () => botLiquidationSales(g.currentPlayer, 100, actions, g.game, g.catalog.board);
  assert.equal(sales()[0].propertyId, 'national_2');
  g.game.activeEmergencyDecree = { id:'transport_strike', roundsRemaining:2 };
  assert.equal(sales()[0].propertyId, 'national_2');
});

test('La randament egal, robotul vinde mai întâi titlul izolat doar cu piața activă', () => {
  for (const enabled of [true, false]) {
    const g = game('national', enabled);
    // Izolăm criteriul de departajare folosind două titluri cu randament egal.
    const actions = { ...g.catalog.actions };
    actions.national_1 = { ...actions.national_1, titlePrice:5000, titleTax:1000 };
    actions.national_2 = { ...actions.national_2, titlePrice:5000, titleTax:1000 };
    actions.national_33 = { ...actions.national_33, titlePrice:1000, titleTax:300 };
    g.currentPlayer.ownedProperties = { national_1: 0, national_2: 0, national_33: 0 };
    g.currentPlayer.money = 0;
    const sales = botLiquidationSales(g.currentPlayer, 100, actions, g.game, g.catalog.board);
    assert.equal(sales[0].propertyId, enabled ? 'national_2' : 'national_1');
  }
});
test('Prețurile de piață acoperă exclusiv titlurile libere, inclusiv la nivelul zero', () => {
  const g = game();
  const [own, opponent, free] = ['national_1','national_2','national_3'].map(id => g.tileOf(id));
  g.currentPlayer.ownedProperties.national_1 = 0;
  g.game.players[1].ownedProperties.national_2 = 2;
  assert.equal(g.marketPrices(), null);
  for (const rate of [-10, 10]) {
    g.currentPlayer.rataInflatieJucator = rate;
    const prices = g.marketPrices();
    assert.equal(prices[own], null);
    assert.equal(prices[opponent], null);
    assert.equal(prices[free], adjusted(g.catalog.actions.national_3.titlePrice, rate));
  }
});

test('Din meniul general, oaspetele intră la masa nationalRapid fără piață și cumpără două anexe', async () => {
  const db = new MemoryDb();
  const host = new OnlineController(new MemoryBackend(db),game(),{newCode:()=>'WXYZ',boardLayout:'national'});
  host.marketEnabled = false;
  const guest = new OnlineController(new MemoryBackend(db),game('old'),{});
  await host.createRoom('Ana','ROSU','nationalRapid');
  await guest.joinRoom('WXYZ','Dan','ALBASTRU');
  await host.startMatch();
  drawInSeatOrder(host);
  const g = host.game;
  assert.equal(guest.game.boardLayout, 'national');
  assert.ok(!guest.game.game.market);
  g.currentIndex = 1;
  const id = 'national_33';
  g.currentPlayer.ownedProperties[id] = 0;
  g.currentPlayer.position = g.tileOf(id) - 1;
  g.roll(1);
  const cash = g.currentPlayer.money;
  assert.ok(guest.game.buyAnnexes(2));
  await new Promise(resolve => setImmediate(resolve));
  for (const match of [guest.game, g]) {
    assert.equal(match.currentPlayer.money, cash - g.catalog.actions[id].annexes.reduce((sum, a) => sum + a.price, 0));
    assert.equal(match.currentPlayer.ownedProperties[id], 2);
    assert.equal(match.pendingOffer, null);
  }
});
