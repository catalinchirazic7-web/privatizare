import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, TILE } from '../js/core/model.js';
import { Game } from '../js/game/game.js';
import { loanCosts, foreclosureOffer } from '../js/core/loans.js';
import { IntentCodec, SnapshotCodec, EV } from '../js/online/protocol.js';
import { applyEvent } from '../js/online/events.js';
import { botLoanAmount } from '../js/core/botAI.js';
import { readData } from './helpers.mjs';

const data = ['board','actions','cards','board_new','marea','national'].map(k => readData(k + '.json'));
function start(layout = 'national', rng = () => 0.99) {
  const g = new Game(buildCatalog(...data), { rng });
  g.startGame([{name:'Ana',colorKey:'ROSU'}, {name:'Dan',colorKey:'ALBASTRU'}], null, null, 1, layout, false, false);
  return g;
}
function secure(g) {
  const borrower = g.currentPlayer;
  borrower.ownedProperties = {national_1:3, national_2:2};
  borrower.recentIncomes = Array(20).fill(4000);
  g.game.stats.national_2 = {visits:{p1:3}, collected:0};
  g.game.bankMoney = 200000;
  g.game.players[1].money = 100000;
}
function charge(g, gross) {
  const [owner, payer] = g.game.players;
  g.rentDue = {ownerId:owner.id, payerId:payer.id, propertyId:'national_1', amount:gross};
  g.payRent();
}
function resume(g) {
  const restored = start();
  restored.restore(SnapshotCodec.decode(SnapshotCodec.encode(g.snapshot())), null);
  return restored;
}
function send(g, e) {
  return applyEvent(g, IntentCodec.decode(IntentCodec.encode(e)));
}

test('Scoring: maximum 20 de chirii brute, garanții, lichidități și contraofertă', () => {
  const g = start();
  assert.equal(g.loanQuote(10000).status, 'denied');
  secure(g);
  g.currentPlayer.recentIncomes = [];
  for (let n = 1; n <= 21; n++) charge(g, n * 10);
  assert.deepEqual(g.currentPlayer.recentIncomes, Array.from({length:20}, (_,i) => (i+2)*10));
  const base = g.loanQuote(125000).approvedMax;
  g.currentPlayer.recentIncomes = [999999, ...g.currentPlayer.recentIncomes];
  assert.equal(g.loanQuote(125000).approvedMax, base);
  g.currentPlayer.recentIncomes = Array(20).fill(4000);
  assert.ok(g.loanQuote(125000).approvedMax > base);
  g.game.players[1].money = 0;
  assert.ok(g.loanQuote(125000).approvedMax < base);
  const limited = g.loanQuote(125000).approvedMax;
  g.game.bankMoney = -50000;   // START și BANCĂ au golit Banca: creditul nu mai e blocat
  assert.equal(g.loanQuote(125000).approvedMax, limited);
  const pool = g.game.jackpotPool;
  assert.equal(g.borrow(10000), true);
  assert.equal(g.game.bankMoney, -60750);
  assert.equal(g.game.jackpotPool, pool + 750);
});

test('Credit online, cost 17,5%, gaj după vizite, rambursare integrală și reluare', () => {
  const g = start();
  secure(g);
  const cash = g.currentPlayer.money;
  const bank = g.game.bankMoney;
  const loan = {t:EV.LOAN, playerId:g.currentPlayer.id, amount:10000};
  assert.equal(send(g, {...loan, playerId:g.game.players[1].id}), false);
  assert.ok(send(g, loan));
  assert.equal(send(g, loan), false);
  assert.deepEqual(loanCosts(10000), {fees:750,interest:1000,total:11750});
  assert.deepEqual(g.currentPlayer.stateBailoutCollateral, ['national_2']);
  const r = resume(g);
  assert.deepEqual(r.currentPlayer, {annexRecovery:false, ...g.currentPlayer});
  assert.equal(r.currentPlayer.money, cash+10000);
  assert.equal(r.currentPlayer.bailoutDeadlineStarts, 15);
  assert.equal(r.game.jackpotPool, 750);
  assert.ok(send(r,{t:EV.PREPAY, playerId:r.currentPlayer.id}));
  assert.equal(r.game.bankMoney, bank+1000);
  assert.equal(r.currentPlayer.money, cash-1750);
  assert.deepEqual(r.currentPlayer.stateBailoutCollateral, []);
  assert.equal(r.currentPlayer.stateBailoutDebt, 0);
});

test('Chirie automată și prin faliment: 10% fond, până la 20% credit, restul proprietarului', () => {
  const g = start();
  secure(g);
  g.borrow(10000);
  const money = g.currentPlayer.money;
  const bank = g.game.bankMoney;
  charge(g, 58000);
  assert.equal(g.game.jackpotPool, 6550);
  assert.equal(g.currentPlayer.money, money+40600);
  assert.equal(g.game.bankMoney, bank+11600);
  assert.equal(g.currentPlayer.stateBailoutDebt, 150);
  const notice = `Creditul lui ${g.currentPlayer.name} a fost stins integral, iar gajul a fost ridicat.`;
  assert.ok(!g.game.history.includes(notice));
  g.game.players[1].money = 1000;
  charge(g, 2000);
  assert.ok(g.debt);
  g.settleDebt([]);
  assert.equal(g.game.history.filter(line => line === notice).length, 1);
  assert.equal(g.game.jackpotPool, 6650);
  assert.equal(g.currentPlayer.money, money+40600+750);
  assert.equal(g.game.bankMoney, bank+11750);
  assert.equal(g.currentPlayer.stateBailoutDebt, 0);
  assert.equal(g.currentPlayer.recentIncomes.at(-1), 1000);
  assert.deepEqual(g.currentPlayer.stateBailoutCollateral, []);
});

test('Executarea oferă cea mai valoroasă garanție accesibilă, inclusiv la sold exact', () => {
  const g = start();
  secure(g);
  assert.ok(g.borrow(30000));
  const [debtor, buyer] = g.game.players;
  debtor.bailoutStartCount = debtor.bailoutDeadlineStarts;
  const offer = () => foreclosureOffer(g.game, buyer.id, g.catalog.actions);
  const expensive = offer();
  buyer.money = expensive.price - 1;
  const affordable = offer();
  assert.ok(affordable.price < expensive.price);
  buyer.money = affordable.price;
  assert.deepEqual(offer(), affordable);
  buyer.money--;
  assert.equal(offer(), null);
  assert.equal(foreclosureOffer(g.game, 'absent', g.catalog.actions), null);
});

for (const amount of [10000, 30000]) test('Executare după cartonaș: recuperare și surplus pentru credit de '+amount, () => {
  const g = start('national', () => 0);
  secure(g);
  g.borrow(amount);
  const [debtor,buyer] = g.game.players;
  assert.equal(debtor.bailoutDeadlineStarts,10);
  debtor.bailoutStartCount = 9;
  assert.equal(foreclosureOffer(g.game,buyer.id,g.catalog.actions),null);
  debtor.position = g.catalog.board.length-1;
  g.game = g.engine.playTurn(g.game, 0, [1]).state;
  assert.equal(g.currentPlayer.bailoutStartCount,10);
  assert.equal(foreclosureOffer(g.game,debtor.id,g.catalog.actions),null);
  g.currentIndex = 1;
  g.currentPlayer.position = g.catalog.board.findIndex(t=>t.type===TILE.BANK)-1;
  g.turnAwaitingEnd = false;
  g.roll(1);
  assert.equal(g.activeDialog.type,'DRAW');
  assert.equal(g.autoDrawReady,false);
  g.drawCard();
  assert.equal(g.activeDialog.type,'CARD');
  g.dismissCard();
  const r = resume(g);
  const offer = r.activeDialog;
  assert.equal(offer.type,'FORECLOSURE');
  const id = amount === 10000 ? 'national_2' : 'national_1';
  assert.equal(offer.propertyId,id);
  const previous = r.game.players[0];
  const level = previous.ownedProperties[id];
  const prop = r.catalog.actions[id];
  const price = Math.round((prop.titlePrice + prop.annexes.slice(0,level).reduce((s,a)=>s+a.price,0))*0.8);
  assert.equal(offer.price,price);
  const debt = previous.stateBailoutDebt, bank = r.game.bankMoney;
  const intent = {t:EV.FORECLOSE, propertyId:id, accept:true, playerId:buyer.id};
  const copy = resume(r);
  copy.currentPlayer.money = 0;
  assert.equal(send(copy,intent),false);
  assert.ok(send(copy,{...intent,accept:false}));
  assert.equal(copy.game.players[0].stateBailoutDebt,debt);
  assert.ok(send(r,intent));
  assert.equal(send(r,intent),false);
  assert.equal(r.currentPlayer.ownedProperties[id],level);
  assert.equal(r.game.players[0].ownedProperties[id],undefined);
  assert.equal(r.game.players[0].money,previous.money+Math.max(0,price-debt));
  assert.equal(r.game.bankMoney,bank+Math.min(price,debt));
  assert.equal(r.game.players[0].stateBailoutDebt,Math.max(0,debt-price));
  assert.deepEqual(r.game.stats[id].visits,{});
});

test('Credit maxim și reținerea din vânzarea voluntară a unui gaj', () => {
  const g = start();
  secure(g);
  for (const p of Object.values(g.catalog.actions)) g.currentPlayer.ownedProperties[p.id] = p.annexes.length;
  g.currentPlayer.recentIncomes = [10000];
  assert.ok(g.borrow(125000));
  const owner = g.currentPlayer;
  const id = owner.stateBailoutCollateral[0];
  const price = Math.round((g.catalog.actions[id].titlePrice + g.catalog.actions[id].annexes.reduce((s,a)=>s+a.price,0)) * 0.8);
  owner.money = 0;
  g.debt = {debtorId:owner.id, creditorId:null, amount:500, reason:'taxă'};
  g.settleDebt([{propertyId:id, annexIndex:null}]);
  assert.equal(g.currentPlayer.stateBailoutDebt, 146875-price);
  assert.equal(g.currentPlayer.money,0);
  assert.equal(g.currentPlayer.ownedProperties[id],undefined);
  assert.ok(!g.currentPlayer.stateBailoutCollateral.includes(id));
  assert.equal(g.debt.amount,500);
});

test('Robotul solicită creditul minim sub 10.000 ECU și respectă evaluarea Băncii', () => {
  for (const [cash, collateral, expectedDebt] of [[9999,true,11750],[10000,true,0],[9999,false,0]]) {
    const g = start();
    if (collateral) secure(g);
    const p = g.currentPlayer;
    p.money = cash;
    p.isBot = true;
    g.turnAwaitingEnd = true;
    g.botNextAction();
    const bot = g.game.players.find(q => q.id === p.id);
    assert.equal(bot.stateBailoutDebt, expectedDebt);
    assert.equal(bot.money, cash + (expectedDebt ? 10000 : 0));
  }
});

test('Robotul acoperă o datorie din creditul aprobat', () => {
  const g = start();
  secure(g);
  g.currentPlayer.isBot = true;
  g.currentPlayer.money = 500;
  g.debt = {debtorId:g.currentPlayer.id, amount:11000, creditorId:null, reason:'taxă'};
  g.botNextAction();
  g.botNextAction();
  assert.equal(g.debt,null);
  assert.equal(g.currentPlayer.stateBailoutDebt,12925);
});

test('Credit în lichidare și alegerea robotului; exclus din celelalte moduri', () => {
  const g = start();
  secure(g);
  g.currentPlayer.money = 0;
  g.debt = {debtorId:g.currentPlayer.id, amount:11000, creditorId:null, reason:'taxă'};
  g.acknowledgeLiquidation();
  assert.equal(botLoanAmount(10950,20000),11000);
  assert.ok(g.borrow(11000));
  assert.equal(g.debt,null);
  assert.equal(g.currentPlayer.money,0);
  for(const layout of ['old','marea']) {
    const classic = start(layout);
    assert.equal(classic.loanQuote(10000),null);
    assert.equal(classic.borrow(10000),false);
    assert.equal(classic.currentPlayer.stateBailoutDebt,undefined);
  }
});

test('Rambursarea parțială online păstrează gajul și respinge plățile duplicate', () => {
  const g = start();
  secure(g);
  assert.ok(g.borrow(10000));
  g.currentPlayer.money = 4000;
  const bank = g.game.bankMoney;
  const event = {t:EV.PREPAY, playerId:g.currentPlayer.id, expectedDebt:11750, amount:3321};
  for (const invalid of [0, -5, 1.5, 4001, 11751]) assert.equal(g.prepay(invalid), false);
  assert.ok(send(g, event));
  assert.equal(send(g, event), false);
  assert.equal(g.currentPlayer.money, 679);
  assert.equal(g.game.bankMoney, bank + 3321);
  const restored = resume(g);
  assert.equal(restored.currentPlayer.stateBailoutDebt, 8429);
  assert.deepEqual(restored.currentPlayer.stateBailoutCollateral, ['national_2']);
  restored.currentPlayer.money = 8429;
  assert.ok(restored.prepay(8429));
  assert.equal(restored.currentPlayer.stateBailoutDebt, 0);
  assert.deepEqual(restored.currentPlayer.stateBailoutCollateral, []);
});
