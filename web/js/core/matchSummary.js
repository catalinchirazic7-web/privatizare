// „Dosarul Partidei”: statistici și titluri satirice calculate din starea finală și din jurnal.
// Pur (fără DOM). Jurnalul poate fi scurtat (online: ultimele rânduri), deci totul are fallback.

export const SHARE_URL = 'https://joc-privatizare.ro';

export const TITLES = Object.freeze({
  winner: 'Mogulul Tranziției',
  hunter: 'Vânător ANAF',
  goodPayer: 'Contribuabil Model',
  banker: 'Clientul Fidel al Băncii',
  survivor: 'Supraviețuitor de Tranziție',
});

const count = (map, name) => map.set(name, (map.get(name) ?? 0) + 1);

/**
 * @param {object} o
 * @param {Array} o.players      jucătorii rămași la final
 * @param {string[]} [o.history]
 * @param {object} [o.stats]     stats[id].collected (id = proprietate sau jucător)
 * @param {object} [o.actions]   catalogul proprietăților, ca să separe proprietățile de jucători în stats
 * @param {number} [o.jackpotPool]
 * @param {string|null} [o.winnerName]
 * @param {string} [o.boardLayout]
 */
export function summarizeMatch({ players = [], history = [], stats = {}, actions = {}, jackpotPool = null, winnerName = null, boardLayout = 'old' }) {
  let taxes = 0;
  let decrees = 0;
  let flagrants = 0;
  const hunters = new Map();
  const goodPayers = new Map();
  const bankUse = new Map();
  for (const line of history) {
    if (typeof line !== 'string') continue;
    const tax = line.match(/\((\d+) ECU impozit/);
    if (tax) taxes += Number(tax[1]);
    if (line.startsWith('Ediție specială:')) decrees++;
    const flagrant = line.match(/^Flagrant ANAF! .+? plătește 15% \(\d+ ECU\)\. (.+?) primește \d+ ECU recompensă/);
    if (flagrant) {
      flagrants++;
      count(hunters, flagrant[1]);
    }
    const good = line.match(/^Bun-platnic confirmat! (.+?) a achitat taxa redusă/);
    if (good) count(goodPayers, good[1]);
    const bank = line.match(/^(.+?) primește un credit de \d+ ECU/) ?? line.match(/^(.+?) a rambursat anticipat \d+ ECU/)
      ?? line.match(/^Creditul lui (.+?) a fost stins integral/);
    if (bank) count(bankUse, bank[1]);
  }

  const top = Object.entries(stats ?? {})
    .filter(([id, s]) => actions[id] && s?.collected > 0)
    .sort((a, b) => b[1].collected - a[1].collected)[0];
  const topProperty = top ? { id: top[0], name: actions[top[0]].name ?? top[0], collected: top[1].collected } : null;

  const best = (map) => Math.max(0, ...map.values());
  const titles = players.map((p) => {
    let title = TITLES.survivor;
    if (p.name === winnerName) title = TITLES.winner;
    else if (hunters.get(p.name) && hunters.get(p.name) === best(hunters)) title = TITLES.hunter;
    else if (goodPayers.has(p.name) || p.luxuryTaxPaid) title = TITLES.goodPayer;
    else if (bankUse.get(p.name) && bankUse.get(p.name) === best(bankUse)) title = TITLES.banker;
    return { name: p.name, title };
  });
  // Câștigătorul eliminat din listă (ex. abandonul celorlalți) primește totuși titlul.
  if (winnerName && !titles.some((t) => t.name === winnerName)) titles.unshift({ name: winnerName, title: TITLES.winner });

  return {
    national: boardLayout === 'national',
    winnerName,
    taxes,
    jackpotPool: Number.isFinite(jackpotPool) ? jackpotPool : null,
    decrees,
    flagrants,
    topProperty,
    titles,
  };
}

const ro = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

/** Text scurt, gata de lipit pe WhatsApp / Facebook. */
export function shareText(summary) {
  const lines = [`🏛️ ${summary.national ? 'Privatizarea Națională' : 'Privatizare'} — Dosarul Partidei`];
  if (summary.winnerName) lines.push(`🏆 ${summary.winnerName} a privatizat tot ce prindea. „${TITLES.winner}”!`);
  for (const t of summary.titles) if (t.name !== summary.winnerName) lines.push(`🎖️ ${t.name} — ${t.title}`);
  if (summary.national) {
    lines.push(`📜 OUG-uri emise: ${summary.decrees} · 🚨 Flagrante ANAF: ${summary.flagrants}`);
    if (summary.taxes > 0) lines.push(`🧾 Impozite pe chirii: ${ro(summary.taxes)} ECU`);
    if (summary.jackpotPool != null) lines.push(`💰 Fondul Statului a rămas cu ${ro(summary.jackpotPool)} ECU`);
  }
  if (summary.topProperty) lines.push(`🏭 Vaca de muls: ${summary.topProperty.name} (${ro(summary.topProperty.collected)} ECU încasați)`);
  lines.push(`Joacă și tu: ${SHARE_URL}`);
  return lines.join('\n');
}
