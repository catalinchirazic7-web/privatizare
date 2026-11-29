import { calculateRent } from './actions.js';

export const decrees = [
  ['cap_metal_chem', 'OUG Plafonare Industrială', 'Chiriile din metalurgie și chimie scad cu 40%.'],
  ['tax_amnesty', 'OUG Amnistie Fiscală', 'Impozitul pe chirii este suspendat.'],
  ['double_bank_rates', 'OUG Austeritate Bancară', 'Creditele noi costă 35% în plus. Rata din chirie urcă la 40%.'],
  ['transport_strike', 'Greva Transportatorilor', 'Proprietățile din transport nu încasează chirie.'],
  ['services_boom', 'OUG Boom Turistic și Bancar', 'Chiriile din servicii cresc cu 35%.'],
  ['annex_subsidy', 'OUG Șantier Național', 'Anexele din construcții și electrotehnică sunt cu 30% mai ieftine.'],
  ['construction_freeze', 'OUG Moratoriu Urbanistic', 'Construirea anexelor este suspendată.'],
  ['double_start_bonus', 'OUG Indexare Electorală', 'Prima de la START se dublează.'],
  ['cash_solidarity_tax', 'OUG Taxă de Solidaritate', 'La START, jucătorii cu peste 40.000 ECU plătesc 10% din sold în Fondul Statului.'],
  ['anaf_crackdown', 'OUG Razie Generală ANAF', 'Pragul taxei de lux scade la 60.000 ECU.'],
].map(([id,title,description]) => ({id,title,description}));

export const active = (state, id) => state.activeEmergencyDecree?.id === id;
export const luxuryThreshold = state => active(state, 'anaf_crackdown') ? 60000 : 100000;
export const owesLuxury = (state,p) => !p.luxuryTaxPaid && p.cumulativeRentProfit >= luxuryThreshold(state);
export const rentTaxRate = state => active(state, 'tax_amnesty') ? 0 : 10;
export const installmentRate = state => active(state, 'double_bank_rates') ? 40 : 20;
export const targetAfter = (laps,rng) => laps + 10 + Math.min(5, Math.floor(rng()*6));
export const opponents = (state,id) => state.players.filter(p => p.id !== id);
export function fiscalPlayer(p = {}, previousProfit = 0) {
  return { cumulativeRentProfit: p.cumulativeRentProfit ?? previousProfit, luxuryTaxPaid: p.luxuryTaxPaid ?? false,
    falseReportsCount: p.falseReportsCount ?? 0, passStartCount: p.passStartCount ?? 0 };
}
export function effectiveRent(state, prop, level) {
  const base = calculateRent(prop,level);
  if (active(state,'cap_metal_chem') && ['metalurgie','chimie'].includes(prop.branch)) return Math.round(base * 0.6);
  if (active(state,'services_boom') && prop.branch === 'servicii') return Math.round(base * 1.35);
  if (active(state,'transport_strike') && prop.branch === 'transport') return 0;
  return base;
}
export function chooseDecree(state, rng) {
  const options = decrees.filter(d => d.id !== state.previousDecreeId);
  const selected = options[Math.min(options.length-1,Math.floor(rng()*options.length))];
  return { ...selected, roundsRemaining: 2, pendingPlayers: state.players.map(p=>p.id) };
}
export function finishFiscalTurn(state, id, rng) {
  const decree = state.activeEmergencyDecree;
  if (!decree) return state;
  const players = state.players.map(p=>p.id);
  const pending = decree.pendingPlayers.filter(pid=>pid !== id && players.includes(pid));
  if (pending.length) return {...state, activeEmergencyDecree:{...decree,pendingPlayers:pending}};
  if (decree.roundsRemaining > 1) return {...state, activeEmergencyDecree:{...decree,roundsRemaining:1,pendingPlayers:players}};
  return {...state, activeEmergencyDecree:null, previousDecreeId:decree.id,
    nextDecreeStartTarget:targetAfter(Math.max(0,...state.players.map(p=>p.passStartCount)),rng),
    history:[...state.history,`A expirat: ${decree.title}.`]};
}

export const fineReason = 'amendă ANAF pentru sesizare nefondată';
export function assessLuxury(state, playerId, targetId) {
  const players = state.players.map(p=>({...p}));
  const who = players.find(p=>p.id === playerId);
  const target = players.find(p=>p.id === targetId);
  if (!who || (targetId != null && (!target || target === who))) return null;
  let pool = state.jackpotPool, bank = state.bankMoney, debt = null, text;
  if (targetId == null) {
    if (owesLuxury(state,who)) {
      const tax = Math.round(who.money * 0.05), half = Math.round(tax / 2);
      who.money -= tax;
      who.luxuryTaxPaid = true;
      pool += half;
      bank += tax-half;
      text = `Bun-platnic confirmat! ${who.name} a achitat taxa redusă de 5% (${tax} ECU) și este protejat împotriva sesizărilor.`;
    } else text = `Verificare ANAF pentru ${who.name}: pragul de ${luxuryThreshold(state)} ECU nu a fost atins sau taxa este deja achitată.`;
  } else if (owesLuxury(state,target)) {
    const total = Math.round(target.money * 0.15), reward = Math.round(target.money * 0.075);
    target.money -= total;
    target.luxuryTaxPaid = true;
    who.money += reward;
    pool += total-reward;
    text = `Flagrant ANAF! ${target.name} plătește 15% (${total} ECU). ${who.name} primește ${reward} ECU recompensă, iar ${total-reward} ECU intră în Fondul Statului.`;
  } else if (++who.falseReportsCount === 1) {
    text = `${who.name}: sesizare ANAF nefondată — primul avertisment! La a doua raportare greșită vei plăti 15.000 ECU amendă.`;
  } else {
    if (who.money < 15000) debt = {debtorId:who.id,creditorId:null,amount:15000,reason:fineReason};
    else { who.money -= 15000; pool += 15000; }
    text = `${who.name}: sesizare ANAF nefondată. Amendă de 15.000 ECU pentru Fondul Statului.`;
  }
  return { debt, state:{...state,players,jackpotPool:pool,bankMoney:bank,history:[...state.history,text],
    fiscalNotice:{serial:(state.fiscalNotice?.serial ?? 0)+1,text}} };
}
