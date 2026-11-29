import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Game} from '../js/game/game.js';
import {buildCatalog} from '../js/core/model.js';
import {GameRules} from '../js/core/rules.js';
import {chooseDecree, decrees, opponents, targetAfter} from '../js/core/fiscal.js';
import {botFiscalAction} from '../js/core/botAI.js';
import {IntentCodec, EV, SnapshotCodec} from '../js/online/protocol.js';
import {applyEvent} from '../js/online/events.js';
import {readData} from './helpers.mjs';

const source = ['board','actions','cards','board_new','marea','national'].map(k=>readData(k+'.json'));
function start(n=2,layout='national',rng=()=>0) {
  const g = new Game(buildCatalog(...source),{rng});
  g.startGame(['ROSU','ALBASTRU','MOV','GALBEN'].slice(0,n).map((colorKey,i)=>({colorKey,name:'Jucător '+i})),null,null,1,layout,false,false);
  return g;
}
function decree(g,id) {
  g.game.activeEmergencyDecree = {...decrees.find(d=>d.id===id), roundsRemaining:2, pendingPlayers:g.game.players.map(p=>p.id)};
}
function restore(g) {
  const other=start();
  other.restore(SnapshotCodec.decode(SnapshotCodec.encode(g.snapshot())),null);
  return other;
}
test('ANAF: opțiuni disponibile în funcție de masă, prag inclusiv, plată unică și împărțire impară',()=>{
  for(const n of [2,3,4]) {
    const g=start(n);
    assert.deepEqual(opponents(g.game,g.currentPlayer.id),g.game.players.slice(1));
    assert.equal(g.anaf(g.currentPlayer.id),false);
    assert.equal(g.anaf('eliminat'),false);
  }
  const g=start();
  const bank=g.game.bankMoney;
  g.currentPlayer.money=1100;
  g.currentPlayer.cumulativeRentProfit=99999;
  g.anaf();
  assert.equal(g.currentPlayer.money,1100);
  g.currentPlayer.cumulativeRentProfit++;
  assert.deepEqual(botFiscalAction(g.game,g.currentPlayer,()=>0),{targetId:null});
  g.anaf();
  assert.equal(g.currentPlayer.money,1045);
  assert.equal(g.game.jackpotPool,28);
  assert.equal(g.game.bankMoney,bank+27);
  assert.ok(restore(g).currentPlayer.luxuryTaxPaid);
  g.anaf();
  assert.equal(g.currentPlayer.money,1045);
});
test('Decizia ANAF a robotului respectă probabilitățile, pragul OUG și primul avertisment', () => {
  const g = start();
  const [bot, rival] = g.game.players;
  const decide = roll => botFiscalAction(g.game, bot, () => roll);
  bot.cumulativeRentProfit = 100000;
  assert.deepEqual(decide(0.649), {targetId:null});
  assert.equal(decide(0.65), null);
  bot.luxuryTaxPaid = true;
  decree(g, 'anaf_crackdown');
  rival.cumulativeRentProfit = 60000;
  assert.deepEqual(decide(0.549), {targetId:rival.id});
  assert.equal(decide(0.55), null);
  rival.luxuryTaxPaid = true;
  rival.money = 60000;
  assert.deepEqual(decide(0.099), {targetId:rival.id});
  assert.equal(decide(0.10), null);
  rival.money--;
  assert.equal(decide(0), null);
  rival.money++;
  bot.falseReportsCount = 1;
  assert.equal(decide(0), null);
});

test('Robotul își asumă riscul fiscal și predă tura după o singură decizie', () => {
  const g = start();
  const bot = g.currentPlayer;
  bot.isBot = true;
  bot.cumulativeRentProfit = 100000;
  g.turnAwaitingEnd = true;
  let calls = 0;
  g.rng = () => { calls++; return 0.8; };
  g.botNextAction();
  assert.equal(calls, 1);
  assert.notEqual(g.currentPlayer.id, bot.id);
  assert.equal(g.game.players[0].luxuryTaxPaid, false);
});

test('Flagrant online: 15%, restul după rotunjire și protecție la intenții duplicate',()=>{
  const g=start();
  const [reporter,target]=g.game.players;
  target.money=101;
  target.cumulativeRentProfit=100001;
  const event=IntentCodec.decode(IntentCodec.encode({t:EV.ANAF,playerId:reporter.id,targetId:target.id,serial:0}));
  assert.deepEqual(botFiscalAction(g.game,reporter,()=>0),{targetId:target.id});
  assert.ok(applyEvent(g,event));
  assert.equal(applyEvent(g,event),false);
  assert.equal(g.game.players[1].money,86);
  assert.ok(g.game.players[1].luxuryTaxPaid);
  assert.equal(g.currentPlayer.money,reporter.money+8);
  assert.equal(g.game.jackpotPool,7);
});
for(const cash of [20000,5000]) test('Sesizări false și recuperarea amenzii cu sold '+cash,()=>{
  let g=start();
  g.currentPlayer.money=cash;
  const target=g.game.players[1].id;
  g.anaf(target);
  assert.equal(g.currentPlayer.falseReportsCount,1);
  assert.equal(g.currentPlayer.money,cash);
  g.anaf(target);
  assert.equal(g.currentPlayer.falseReportsCount,2);
  const bank=g.game.bankMoney;
  if(cash<15000) {
    g=restore(g);
    assert.equal(g.debt.amount,15000);
    g.settleDebt([]);
  }
  assert.equal(g.game.jackpotPool,Math.min(15000,cash));
  assert.equal(g.game.bankMoney,bank);
});

function lap(g,idx=0) {
  g.game.players[idx].position=g.catalog.board.length-1;
  g.game=g.engine.playTurn(g.game,idx,[1]).state;
}
test('Prag al liderului, două runde ale tuturor, reluare și următorul prag fără repetiție',()=>{
  for(let i=0;i<6;i++) assert.equal(targetAfter(0,()=>i/6),10+i);
  let g=start(3);
  for(let i=0;i<9;i++) lap(g,1);
  lap(g);
  assert.equal(g.game.activeEmergencyDecree,null);
  lap(g,1);
  assert.equal(g.game.activeEmergencyDecree.id,'cap_metal_chem');
  g.currentIndex=1;
  for(let i=0;i<6;i++) {
    if(i===2) g=restore(g);
    g.handoverTo=null;
    g.turnAwaitingEnd=true;
    g.endTurn();
    assert.equal(g.game.activeEmergencyDecree?.roundsRemaining,i<2?2:i<5?1:undefined);
  }
  assert.equal(g.game.nextDecreeStartTarget,20);
  assert.equal(g.game.previousDecreeId,'cap_metal_chem');
  for(const d of decrees) for(const r of [0,0.5,0.999]) assert.notEqual(chooseDecree({...g.game,previousDecreeId:d.id},()=>r).id,d.id);
});
for(const [id,branch,factor] of [['cap_metal_chem','chimie',0.6],['cap_metal_chem','metalurgie',0.6],['transport_strike','transport',0],['services_boom','servicii',1.35]]) {
  test(id+' pe '+branch,()=>{
    const g=start();
    decree(g,id);
    const prop=Object.values(g.catalog.actions).find(p=>p.branch===branch);
    g.game.players[1].ownedProperties[prop.id]=0;
    g.currentPlayer.position=g.tileOf(prop.id)-1;
    g.roll(1);
    assert.equal(g.lastRent?.amount ?? 0,Math.round(prop.titleTax*factor)-Math.round(Math.round(prop.titleTax*factor)*0.10));
    assert.equal(g.game.players[1].cumulativeRentProfit,g.lastRent?.amount ?? 0);
  });
}
test('Amnistie și austeritate: impozit, ofertă de credit nou și rambursare din chirii',()=>{
  for(const id of ['tax_amnesty','double_bank_rates']) {
    const g=start();
    decree(g,id);
    g.currentPlayer.ownedProperties={national_1:3};
    g.currentPlayer.recentIncomes=[5000];
    g.game.bankMoney=50000;
    assert.ok(g.borrow(10000));
    const austerity=id==='double_bank_rates';
    assert.equal(g.currentPlayer.stateBailoutDebt,austerity?13500:11750);
    g.rentDue={payerId:g.game.players[1].id,ownerId:g.currentPlayer.id,propertyId:'national_1',amount:2000};
    g.payRent();
    assert.equal(g.lastRent.tax,austerity?200:0);
    assert.equal(g.lastRent.repayment,austerity?800:400);
    assert.equal(g.currentPlayer.cumulativeRentProfit,austerity?1000:1600);
  }
});
test('Șantier și moratoriu prin oferta de pe tablă și cumpărarea manuală',()=>{
  const g=start();
  const prop=Object.values(g.catalog.actions).find(p=>p.branch==='construcții');
  g.currentPlayer.ownedProperties[prop.id]=0;
  decree(g,'annex_subsidy');
  g.currentPlayer.position=g.tileOf(prop.id)-1;
  g.roll(1);
  assert.equal(g.offer.option.annex.price,Math.round(prop.annexes[0].price*0.7));
  g.acceptOffer();
  decree(g,'construction_freeze');
  g.buyNextAnnex(prop.id);
  assert.equal(g.currentPlayer.ownedProperties[prop.id],1);
  g.currentPlayer.position=g.tileOf(prop.id)-1;
  assert.equal(g.engine.playTurn(g.game,0,[1]).offer,null);
});
test('Prima dublă, solidaritate la soldul dinainte de primă și prag ANAF temporar',()=>{
  for(const [id,cash,tax,bonus] of [['double_start_bonus',40000,0,2],['cash_solidarity_tax',40000,0,1],['cash_solidarity_tax',40010,4001,1]]) {
    const g=start();
    decree(g,id);
    g.currentPlayer.money=cash;
    lap(g);
    assert.equal(g.game.jackpotPool,tax);
    assert.equal(g.currentPlayer.money,cash-tax+GameRules.START_BONUS*bonus);
  }
  const g=start();
  decree(g,'anaf_crackdown');
  g.currentPlayer.cumulativeRentProfit=60000;
  g.anaf();
  assert.ok(g.currentPlayer.luxuryTaxPaid);
  for(const layout of ['old','marea']) assert.equal(start(2,layout).anaf(),false);
});
