import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../js/game/game.js';
import { estateTax, estateValue } from '../js/core/actions.js';
import { buildCatalog,TILE } from '../js/core/model.js';
import { SnapshotCodec,EV } from '../js/online/protocol.js';
import { applyEvent } from '../js/online/events.js';
import { OnlineController } from '../js/online/controller.js';
import { MemoryBackend,MemoryDb, drawInSeatOrder } from './memoryBackend.mjs';
import { readData } from './helpers.mjs';

const catalog = buildCatalog(...['board','actions','cards','board_new','marea','national'].map(k => readData(k+'.json')));
const seats = [{name:'Ana',colorKey:'ROSU'},{name:'Dan',colorKey:'ALBASTRU'}];
function arrival(layout='national', enabled=true) {
  const g = new Game(catalog);
  g.startGame(seats, null, null, 1, layout, false, enabled);
  g.currentPlayer.position = g.catalog.board.findIndex(t => t.type === TILE.CASA)-1;
  g.roll(1);
  return g;
}
test('Patrimoniu la valoarea tipărită, rotunjire și prag minim la fiecare procent', () => {
  const g = arrival();
  const me = g.currentPlayer;
  me.ownedProperties = { national_1:2, national_6:1 };
  me.paidPrices = { national_1:{0:4250,1:2550,2:2550} };
  const {national_1: sidex, national_6: alro} = g.catalog.actions;
  const base = sidex.titlePrice + sidex.annexes[0].price + sidex.annexes[1].price + alro.titlePrice + alro.annexes[0].price;
  assert.equal(estateValue(me,g.catalog.actions),base);
  for (let p=1;p<=6;p++) assert.equal(estateTax(0,p),100*p);
  assert.equal(estateTax(36600,4),1460);
  assert.equal(estateTax(10500,1),110);
});
test('Odihna costă 1% și durează trei rânduri proprii, inclusiv cu inflația oprită', () => {
  const g = arrival('national',false);
  assert.equal(g.activeDialog.type,'HOUSE_CHOICE');
  const balance = g.currentPlayer.money, bank = g.game.bankMoney;
  assert.ok(g.chooseHouse(false));
  assert.equal(g.currentPlayer.money,balance-100);
  assert.equal(g.game.bankMoney,bank+100);
  for (let remaining=3;remaining>0;remaining--) {
    assert.equal(g.currentPlayer.skipTurns,remaining);
    g.turnAwaitingEnd = false;
    g.beginTurnIfSkipping();
    assert.equal(g.turnAwaitingEnd,true);
  }
  g.turnAwaitingEnd = false;
  g.beginTurnIfSkipping();
  assert.equal(g.turnAwaitingEnd,false);
  for (const layout of ['old','marea']) {
    const classic = arrival(layout);
    assert.equal(classic.currentPlayer.skipTurns,2);
    assert.ok(!classic.game.houseTax);
    assert.equal(classic.chooseHouse(true),false);
  }
});
for(let p=1;p<=6;p++) test('Bypass cu zar '+p+' inclusiv în prezența altui jucător la odihnă', () => {
  const g = arrival();
  const cash = g.currentPlayer.money, bank = g.game.bankMoney;
  g.game.players[1].position = g.currentPlayer.position;
  g.game.players[1].houseSince = 1;
  g.rng = () => (p-.5)/6;
  g.chooseHouse(true);
  assert.equal(g.activeDialog.type,'HOUSE_RESULT');
  assert.equal(g.activeDialog.percent,p);
  assert.equal(g.currentPlayer.money,cash-p*100);
  assert.equal(g.game.bankMoney,bank+p*100);
  assert.equal(g.currentPlayer.skipTurns,0);
  assert.equal(g.engine.isWaitingAtHouse(g.game,0),false);
  assert.equal(g.engine.isWaitingAtHouse(g.game,1),false);
  assert.ok(g.game.history.includes(g.game.bypassNotice.text));
  const resumed = new Game(catalog);
  resumed.restore(SnapshotCodec.decode(SnapshotCodec.encode(g.snapshot())),null);
  assert.equal(resumed.activeDialog.percent,p);
  assert.equal(resumed.chooseHouse(true),false);
  assert.ok(resumed.acknowledgeHouse());
  resumed.turnAwaitingEnd=false;
  resumed.roll(1);
  assert.notEqual(resumed.currentPlayer.position,g.currentPlayer.position);
});
test('Impozitul datorat se fixează înainte de lichidare și se achită o singură dată', () => {
  for(const bypass of [true,false]) {
    const g=arrival();
    g.currentPlayer.ownedProperties={national_1:3};
    g.currentPlayer.money=0;
    g.rng=()=>0.99;
    const bank=g.game.bankMoney;
    g.chooseHouse(bypass);
    if(bypass) g.acknowledgeHouse();
    g.acknowledgeLiquidation();
    const prop = g.catalog.actions.national_1;
    const debt = estateTax(prop.annexes.reduce((sum, a) => sum + a.price, prop.titlePrice), bypass ? 6 : 1);
    const sale = Math.floor(prop.annexes[2].price * 80 / 100);
    assert.equal(g.activeDialog.debt.amount,debt);
    assert.equal(g.game.bankMoney,bank);
    g.settleDebt([{propertyId:'national_1',annexIndex:3}]);
    assert.equal(g.debt,null);
    assert.equal(g.currentPlayer.money,sale-debt);
    assert.equal(g.game.bankMoney,bank-sale+debt);
    assert.equal(g.currentPlayer.skipTurns,bypass?0:3);
  }
});
test('Cartonașul care mută pionul în Casă deschide alegerea. AI ține cont de dezvoltare și rezervă', () => {
  const g=arrival();
  g.game.houseTax=null;
  g.currentPlayer.position--;
  g.shownCard={kind:'TELEX'};
  g.pendingMove=1;
  g.dismissCard();
  assert.equal(g.activeDialog.type,'HOUSE_CHOICE');
  assert.ok(g.botShouldBypass());
  g.currentPlayer.money=600;
  assert.equal(g.botShouldBypass(),false);
  g.currentPlayer.money=100000;
  for(const prop of Object.values(g.catalog.actions)) g.game.players[1].ownedProperties[prop.id]=prop.annexes.length;
  assert.equal(g.botShouldBypass(),false);
});
test('Oaspetele alege bypass, gazda calculează zarul și ambele dispozitive primesc aceeași plată',async()=>{
  const db=new MemoryDb();
  const host=new OnlineController(new MemoryBackend(db),new Game(catalog),{newCode:()=>'WXYZ', boardLayout:'national'});
  const guest=new OnlineController(new MemoryBackend(db),new Game(catalog),{});
  await host.createRoom('Ana','ROSU','national');
  await guest.joinRoom('WXYZ','Dan','ALBASTRU');
  await host.startMatch();
  drawInSeatOrder(host);
  const h=host.game, client=guest.game;
  h.currentIndex=1;
  h.currentPlayer.position=h.catalog.board.findIndex(t=>t.type===TILE.CASA)-1;
  h.roll(1);
  assert.equal(client.activeDialog.type,'HOUSE_CHOICE');
  assert.equal(applyEvent(h,{t:EV.BYPASS,playerId:h.game.players[0].id}),false);
  h.rng=()=>.55;
  client.rng=()=>{throw Error('doar gazda aruncă')};
  assert.ok(client.chooseHouse(true));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(client.activeDialog.percent,4);
  assert.equal(h.currentPlayer.money,client.currentPlayer.money);
  assert.deepEqual(h.game.bypassNotice,client.game.bypassNotice);
  client.acknowledgeHouse();
  assert.ok(!h.activeDialog);
});

test('Patrimoniul ignoră titlurile absente și selectează anexele după index', () => {
  const prop = {titlePrice: 1000, annexes: [{index: 2, price: 700}, {index: 1, price: 400}]};
  assert.equal(estateValue({ownedProperties: {obsolete: 1, firm: 1}}, {firm: prop}), 1400);
});

test('Ieșirea din Casă șterge vechea ordine de așteptare, iar revenirea permite bypass', () => {
  const g = arrival();
  g.chooseHouse(false);
  const p = g.currentPlayer;
  assert.ok(p.houseSince > 0);
  g.game = g.engine.moveBy(g.game, 0, 1).state;
  assert.equal(g.currentPlayer.houseSince, -1);
  g.game = g.engine.moveBy(g.game, 0, -1).state;
  assert.ok(g.chooseHouse(true));
  assert.equal(g.engine.isWaitingAtHouse(g.game, 0), false);
});
for (const bypass of [false, true]) test('Abandon cu impozitul deschis, bypass=' + bypass, () => {
  const g = arrival();
  if (bypass) g.chooseHouse(true);
  const id = g.currentPlayer.id;
  assert.equal(g.game.houseTax.playerId, id);
  assert.ok(g.abandon(id));
  assert.equal(g.game.houseTax, null);
  assert.notEqual(g.currentPlayer.id, id);
  assert.ok(!g.activeDialog?.type.startsWith('HOUSE_'));
});

test('O intenție de vânzare repetată nu vinde altă anexă și nu blochează următoarea decizie', () => {
  const g = arrival();
  g.currentPlayer.money = 0;
  g.currentPlayer.ownedProperties.national_33 = 2;
  g.chooseHouse(true);
  g.acknowledgeHouse();
  // Forțăm o datorie mai mare decât valoarea primei anexe vândute.
  const firstSale = Math.floor(g.catalog.actions.national_33.annexes[1].price * 80 / 100);
  g.debt = {debtorId:g.currentPlayer.id, amount:firstSale + 1, creditorId:null, reason:'taxă'};
  g.acknowledgeLiquidation();
  const sell = {t:EV.SELL, playerId:g.currentPlayer.id, propertyId:'national_33', annexIndex:2};
  assert.ok(applyEvent(g,sell));
  const cash = g.currentPlayer.money;
  assert.equal(applyEvent(g,sell),false);
  assert.equal(g.currentPlayer.money,cash);
  assert.equal(g.currentPlayer.ownedProperties.national_33,1);
  assert.ok(applyEvent(g,{...sell,annexIndex:1}));
});
