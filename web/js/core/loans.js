import { estateValue } from './actions.js';

export function loanFields(p = {}) {
  return {
    recentIncomes: p.recentIncomes ?? [], stateBailoutDebt: p.stateBailoutDebt ?? 0,
    stateBailoutCollateral: p.stateBailoutCollateral ?? [], bailoutStartCount: p.bailoutStartCount ?? 0,
    bailoutDeadlineStarts: p.bailoutDeadlineStarts ?? 0,
  };
}

export function loanCosts(principal, state = {}) {
  const multiplier = state.activeEmergencyDecree?.id === 'double_bank_rates' ? 2 : 1;
  const interest = Math.round(principal * 0.10 * multiplier);
  const fees = Math.round(principal * 0.05 * multiplier) + Math.round(principal * 0.025 * multiplier);
  return { interest, fees, total: principal + interest + fees };
}

function collateralValue(player, propertyId, actions) {
  return Math.round(estateValue({ ownedProperties: { [propertyId]: player.ownedProperties[propertyId] } }, actions) * 0.8);
}

export function evaluateLoanRequest(state, player, requestedAmount, actions) {
  const incomes = player.recentIncomes.slice(-20);
  const average = incomes.reduce((sum, n) => sum + n, 0) / (incomes.length || 1);
  const cap = estateValue(player, actions) * 0.8;
  const rivals = state.players.filter(p => p.id !== player.id);
  const cash = rivals.reduce((sum, p) => sum + p.money, 0) / (rivals.length || 1);
  const factor = 0.5 + 0.5 * Math.min(1, Math.max(0, cash) / 50000);
  const score = Math.min(cap, cap * 0.5 + average * 20) * factor;
  // Banca Centrală nu e limitată de soldul ei (START și BANCĂ îl pot duce sub zero în partidele lungi).
  const approvedMax = 1000 * Math.floor(Math.max(0, Math.min(125000, score)) / 1000);
  if (player.stateBailoutDebt || approvedMax < 10000) {
    return { approvedMax: 0, status: 'denied', reason: player.stateBailoutDebt ? 'Ai deja un credit activ.' :
      'Garanțiile și încasările nu acoperă creditul minim de 10.000 ECU.' };
  }
  if (!Number.isInteger(requestedAmount) || requestedAmount % 1000 || requestedAmount < 10000 || requestedAmount > 125000)
    return { approvedMax, status: 'denied', reason: 'Alege între 10.000 și 125.000 ECU, în pași de 1.000.' };
  return { approvedMax, status: requestedAmount > approvedMax ? 'counter' : 'approved' };
}

// Gajăm întâi proprietățile vizitate frecvent, până la acoperirea soldului cu dobândă și comisioane.
export function issueLoan(state, player, principal, actions, rng) {
  if (evaluateLoanRequest(state, player, principal, actions).status !== 'approved') return null;
  const visits = id => Object.values(state.stats?.[id]?.visits ?? {}).reduce((a, b) => a + b, 0);
  const ids = Object.keys(player.ownedProperties).sort((a,b) => visits(b) - visits(a) || a.localeCompare(b));
  const { fees, total } = loanCosts(principal,state);
  const pledged = [];
  let cover = 0;
  for (const id of ids) {
    pledged.push(id);
    cover += collateralValue(player, id, actions);
    if (cover >= total) break;
  }
  const deadline = 10 + Math.min(5, Math.floor(rng() * 6));
  const borrower = { ...player, money: player.money + principal, stateBailoutDebt: total,
    stateBailoutCollateral: pledged, bailoutStartCount: 0, bailoutDeadlineStarts: deadline };
  return { ...state, bankMoney: state.bankMoney - principal - fees, jackpotPool: state.jackpotPool + fees,
    players: state.players.map(p => p.id === player.id ? borrower : p),
    history: [...state.history, `${player.name} primește un credit de ${principal} ECU. Total de rambursat: ${total} ECU în ${deadline} treceri prin START.`] };
}

// Apelantul lucrează pe propria copie a jucătorului și virează suma returnată Băncii.
export function reduceLoan(player, payment) {
  const paid = Math.min(player.stateBailoutDebt ?? 0, payment);
  if (!paid) return 0;
  player.stateBailoutDebt -= paid;
  if (!player.stateBailoutDebt) {
    player.stateBailoutCollateral = [];
    player.bailoutStartCount = player.bailoutDeadlineStarts = 0;
  }
  return paid;
}

export function foreclosureOffer(state, buyerId, actions) {
  const buyer = state.players.find(p => p.id === buyerId);
  if (!buyer) return null;
  let best = null;
  for (const debtor of state.players) {
    if (debtor.id === buyerId || !debtor.stateBailoutDebt || debtor.bailoutStartCount < debtor.bailoutDeadlineStarts) continue;
    for (const propertyId of debtor.stateBailoutCollateral) {
      if (debtor.ownedProperties[propertyId] == null) continue;
      const price = collateralValue(debtor, propertyId, actions);
      if (price <= buyer.money && (!best || price > best.price)) best = { buyerId, debtorId: debtor.id, propertyId, price };
    }
  }
  return best;
}

export function foreclose(state, offer) {
  const { buyerId, debtorId, propertyId, price } = offer;
  const buyer = state.players.find(p => p.id === buyerId);
  const debtor = state.players.find(p => p.id === debtorId);
  if (!buyer || buyer.money < price || !debtor?.stateBailoutCollateral.includes(propertyId)) return null;
  const previous = { ...debtor, ownedProperties: { ...debtor.ownedProperties },
    stateBailoutCollateral: debtor.stateBailoutCollateral.filter(id => id !== propertyId) };
  const next = { ...buyer, money: buyer.money - price,
    ownedProperties: { ...buyer.ownedProperties, [propertyId]: debtor.ownedProperties[propertyId] } };
  delete previous.ownedProperties[propertyId];
  if (previous.paidPrices) {
    previous.paidPrices = { ...previous.paidPrices };
    delete previous.paidPrices[propertyId];
  }
  const recovered = reduceLoan(previous, price);
  const surplus = price - recovered;
  previous.money += surplus;
  return { ...state, foreclosure: null, bankMoney: state.bankMoney + recovered,
    stats: { ...state.stats, [propertyId]: { ...state.stats[propertyId], visits: {}, collected: state.stats[propertyId]?.collected ?? 0 } },
    players: state.players.map(p => p.id === buyerId ? next : p.id === debtorId ? previous : p),
    history: [...state.history, `${buyer.name} cumpără prin executare silită. Banca recuperează ${recovered} ECU. ${previous.name} primește surplusul de ${surplus} ECU.`] };
}
