// Economia individuală este activă numai într-o partidă națională cu opțiunea bifată.
export const signed = value => value > 0 ? `+${value}%` : `${value}%`;

export const marketCards = [
  ['bnr', 'Intervenție BNR / Stabilizare monetară pentru companiile tale', -5],
  ['contracte', 'Contracte externe avantajoase', -4],
  ['blocaj', 'Blocaj financiar și dobânzi penalizatoare', 5],
].map(([id, reason, delta]) => ({
  id: 'national_market_' + id,
  text: `${reason}: ${delta < 0 ? 'deflație' : 'inflație'} ${signed(delta)} la următoarele achiziții!`,
  effects: [{ type: 'market', delta, reason }],
}));

export function newMarket() {
  return { serial: 0, notices: [] };
}

// Cimentul și metalurgia sunt compatibile în ambele sensuri.
export function linksToPortfolio(player, actions, target) {
  const branch = target?.branch;
  if (!branch) return false;
  return Object.keys(player.ownedProperties).some(id => {
    const other = actions[id]?.branch;
    return id !== target.id && other && (branch === other ||
      (branch === 'construcții' && other === 'metalurgie') ||
      (branch === 'metalurgie' && other === 'construcții'));
  });
}

export function changeRate(tx, idx, delta, reason) {
  if (!tx.market) return;
  const player = tx.players[idx];
  const old = player.rataInflatieJucator ?? 0;
  const rate = Math.max(-15, Math.min(30, old + delta));
  player.rataInflatieJucator = rate;
  const direction = rate < old ? 'Deflație' : rate > old ? 'Inflație' : 'Rată stabilă';
  const text = `${player.name} — ${reason}: ${direction} ${signed(rate - old)} (actual: ${signed(rate)})`;
  const serial = tx.market.serial + 1;
  tx.market = { serial, notices: [...tx.market.notices.slice(-19), { serial, text }] };
  tx.events.push(text);
}

const fragmented = [[10,-1], [30,1], [60,2], [85,3], [100,4]];
const integrated = [[15,-4], [35,-3], [60,-2], [80,-1], [95,0], [100,1]];

export function startAdjustment(tx, idx, recall, rng) {
  const player = tx.players[idx];
  const actions = tx.engine.actions;
  const synergy = Object.keys(player.ownedProperties).some(id => linksToPortfolio(player, actions, actions[id]));
  const roll = rng();
  const table = synergy ? integrated : fragmented;
  const [, delta] = table.find(([limit]) => roll < limit / 100) ?? table[table.length - 1];
  const trigger = recall ? 'Rechemat urgent la START (2× consecutiv, fără bonus)' : 'Tură la START';
  changeRate(tx, idx, delta, `${trigger} · ${synergy ? 'Sinergie industrială' : 'Portofoliu neintegrat'}`);
}

export function purchasePrice(state, player, prop, level = 0) {
  let base = level ? prop.annexes[level - 1].price : prop.titlePrice;
  if (level && state.activeEmergencyDecree?.id === 'annex_subsidy' && ['construcții','electrotehnică'].includes(prop.branch)) base = Math.round(base * 0.70);
  if (!state.market || !prop.national) return base;
  return Math.round(base * (100 + (player.rataInflatieJucator ?? 0)) / 1000) * 10;
}
