import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../js/game/game.js';
import { buildCatalog, TILE } from '../js/core/model.js';
import { linksToPortfolio, marketCards, startAdjustment } from '../js/core/market.js';
import { calculateRent, componentSaleValue } from '../js/core/actions.js';
import { OnlineController } from '../js/online/controller.js';
import { SnapshotCodec } from '../js/online/protocol.js';
import { MemoryDb, MemoryBackend } from './memoryBackend.mjs';
import { readData } from './helpers.mjs';

const catalog = buildCatalog(...['board','actions','cards','board_new','marea','national'].map(k => readData(k+'.json')));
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
  assert.equal(g.priceFor(fieni,1),550);
  assert.equal(g.priceFor(fieni,1,g.game.players[1]),600);
  buy(fieni.id,1);
  g.currentPlayer.rataInflatieJucator = 20;
  buy(fieni.id,2);
  assert.equal(g.currentPlayer.rataInflatieJucator,18);
  assert.equal(calculateRent(fieni,2),2000);
  const restored = new Game(catalog);
  restored.restore(SnapshotCodec.decode(SnapshotCodec.encode(g.snapshot())),null);
  assert.deepEqual(restored.currentPlayer.paidPrices[fieni.id],{0:930,1:550,2:720});
  assert.equal(componentSaleValue(fieni,2,restored.currentPlayer),480);
  const debt = {debtorId:g.currentPlayer.id,amount:1,creditorId:null,reason:'taxă'};
  const cash = g.currentPlayer.money;
  g.game = g.engine.settleDebt(g.game,debt,[{propertyId:fieni.id}]).state;
  assert.equal(g.currentPlayer.money,cash+744+440+480-1);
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
  host.game.currentPlayer.position = host.game.catalog.board.length-1;
  host.game.roll(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(guest.game.currentPlayer.rataInflatieJucator,2);
  assert.deepEqual(guest.game.game.market,host.game.game.market);
  assert.equal(guest.game.priceFor(guest.game.catalog.actions.national_1,0),5100);
  assert.equal(guest.game.game.players[1].rataInflatieJucator,0);
});

test('Achiziția rapidă a oaspetelui aplică aceeași rată tuturor anexelor și bonusul doar la final', async () => {
  const db = new MemoryDb();
  const host = new OnlineController(new MemoryBackend(db),game(),{newCode:()=>'WXYZ',boardLayout:'national'});
  const guest = new OnlineController(new MemoryBackend(db),game(),{});
  await host.createRoom('Ana','ROSU','nationalRapid');
  await guest.joinRoom('WXYZ','Dan','ALBASTRU');
  await host.startMatch();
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
  assert.equal(h.currentPlayer.money,cash-1080);
  assert.deepEqual(h.currentPlayer.paidPrices[id],{1:540,2:540});
  assert.equal(guest.game.currentPlayer.rataInflatieJucator,-12);
  assert.equal(guest.game.currentPlayer.ownedProperties[id],2);
});
