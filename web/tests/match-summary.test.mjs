import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { summarizeMatch, shareText, TITLES, SHARE_URL } from '../js/core/matchSummary.js';
import { TABLE_THEMES } from '../js/game/gameScreen.js';
import { Game } from '../js/game/game.js';
import { SnapshotCodec } from '../js/online/protocol.js';
import { loadRealCatalog } from './helpers.mjs';

const actions = { national_1: { name: 'Combinatul Siderurgic' }, national_2: { name: 'Hotel Dunărea' } };
const history = [
  'Ana încasează net 900 ECU din chirie (100 ECU impozit 10% în Fondul de Rezervă al Statului).',
  'Dan încasează net 1800 ECU din chirie (200 ECU impozit 10% în Fondul de Rezervă al Statului, 400 ECU rambursare credit).',
  'Ediție specială: OUG Amnistie Fiscală. Impozitul pe chirii este suspendat.',
  'Ediție specială: OUG Razie Generală ANAF. Pragul taxei de lux scade la 60.000 ECU.',
  'Flagrant ANAF! Dan plătește 15% (9000 ECU). Ana primește 4500 ECU recompensă, iar 4500 ECU intră în Fondul Statului.',
  'Bun-platnic confirmat! Ion Popescu a achitat taxa redusă de 5% (2000 ECU) și este protejat împotriva sesizărilor.',
  'Dan primește un credit de 30000 ECU. Total de rambursat: 35250 ECU în 12 treceri prin START.',
  'Dan a rambursat anticipat 5000 ECU. Rest de plată: 30250 ECU.',
];
const players = [{ name: 'Mara' }, { name: 'Ana' }, { name: 'Ion Popescu' }, { name: 'Dan' }];
const stats = {
  national_1: { visits: {}, collected: 5000 },
  national_2: { visits: {}, collected: 12000 },
  p0: { visits: {}, collected: 99999 },   // încasările unui jucător nu sunt o proprietate
};

test('Dosarul Partidei: statistici din jurnal și stare', () => {
  const s = summarizeMatch({ players, history, stats, actions, jackpotPool: 41000, winnerName: 'Mara', boardLayout: 'national' });
  assert.equal(s.taxes, 300);
  assert.equal(s.decrees, 2);
  assert.equal(s.flagrants, 1);
  assert.equal(s.jackpotPool, 41000);
  assert.deepEqual(s.topProperty, { id: 'national_2', name: 'Hotel Dunărea', collected: 12000 });
});

test('titluri satirice după faptele din meci, cu fallback', () => {
  const s = summarizeMatch({ players: [...players, { name: 'Gelu' }], history, stats, actions, winnerName: 'Mara', boardLayout: 'national' });
  assert.deepEqual(s.titles, [
    { name: 'Mara', title: TITLES.winner },
    { name: 'Ana', title: TITLES.hunter },
    { name: 'Ion Popescu', title: TITLES.goodPayer },
    { name: 'Dan', title: TITLES.banker },
    { name: 'Gelu', title: TITLES.survivor },
  ]);
  // bun-platnic știut doar din stare (jurnal scurtat online)
  const t = summarizeMatch({ players: [{ name: 'Ilie', luxuryTaxPaid: true }], history: [] });
  assert.equal(t.titles[0].title, TITLES.goodPayer);
  // câștigătorul care nu mai e în listă (abandonul celorlalți) primește titlul
  assert.equal(summarizeMatch({ players: [], winnerName: 'Mara' }).titles[0].title, TITLES.winner);
});

test('joc scurt sau clasic: fără jurnal, fără Fond, fără erori', () => {
  const s = summarizeMatch({ players: [{ name: 'Ana' }, { name: 'Dan' }], history: [null, 42], winnerName: 'Ana' });
  assert.equal(s.national, false);
  assert.equal(s.taxes, 0);
  assert.equal(s.topProperty, null);
  assert.equal(s.jackpotPool, null);
  const text = shareText(s);
  assert.match(text, /^🏛️ Privatizare — Dosarul Partidei/);
  assert.doesNotMatch(text, /OUG|Fondul/);
  assert.ok(text.endsWith(`Joacă și tu: ${SHARE_URL}`));
});

test('rezumatul partajabil e scurt și conține faptele cheie', () => {
  const text = shareText(summarizeMatch({ players, history, stats, actions, jackpotPool: 1234567, winnerName: 'Mara', boardLayout: 'national' }));
  const lines = text.split('\n');
  assert.equal(lines[0], '🏛️ Privatizarea Națională — Dosarul Partidei');
  assert.match(text, /🏆 Mara .*Mogulul Tranziției/);
  assert.match(text, /🎖️ Ana — Vânător ANAF/);
  assert.match(text, /OUG-uri emise: 2 · 🚨 Flagrante ANAF: 1/);
  assert.match(text, /Fondul Statului a rămas cu 1\.234\.567 ECU/);
  assert.match(text, /Hotel Dunărea \(12\.000 ECU încasați\)/);
  assert.ok(lines.length <= 12);
  assert.ok(text.includes('joc-privatizare.ro'));
});

test('temele mesei: toate temele clasice și de sezon, fiecare cu stil', () => {
  assert.deepEqual(Object.keys(TABLE_THEMES), ['classic', 'wood', 'modern', 'office', 'neon97', 'lawn', 'winter', 'autumn']);
  assert.equal(TABLE_THEMES.office, 'Birou de Stat');
  assert.equal(TABLE_THEMES.neon97, 'Neon ’97');
  const css = fs.readFileSync(new URL('../css/style.css', import.meta.url), 'utf8');
  for (const theme of Object.keys(TABLE_THEMES)) assert.match(css, new RegExp(`\\.board-wrap\\[data-theme="${theme}"\\]`));
});

test('revanșa reține setările partidei locale; reluarea și online-ul nu le au', () => {
  const g = new Game(loadRealCatalog());
  const setup = [{ name: 'Ana', colorKey: 'ROSU' }, { name: 'Robot', colorKey: 'ALBASTRU', isBot: true, catalin: true }];
  g.startGame(setup, null, 30, 2, 'national', true, false);
  assert.deepEqual(g.lastSetup, { setup, moneyPerPlayer: null, timeLimitMinutes: 30, diceCount: 2, boardLayout: 'national', rapidMode: true, marketEnabled: false });
  setup[0].name = 'Altul';
  assert.equal(g.lastSetup.setup[0].name, 'Ana', 'copie, nu referință');
  const snap = g.snapshot();
  g.restore(SnapshotCodec.decode(SnapshotCodec.encode(snap)), null);
  assert.equal(g.lastSetup, null);
  g.startGame([{ name: 'Ana', colorKey: 'ROSU' }, { name: 'Dan', colorKey: 'VERDE' }]);
  g.enterOnlineHost('p0');
  assert.equal(g.lastSetup, null);
});

test('momentele-cheie: credit stins, executare silită, jackpot și anexă nouă', async () => {
  const { GameScreen } = await import('../js/game/gameScreen.js');
  const { sound } = await import('../js/audio.js');
  const played = [];
  for (const name of ['anaf', 'decree', 'foreclose', 'loanPaid', 'jackpot']) sound[name] = () => played.push(name);
  const screen = Object.create(GameScreen.prototype);
  const stamps = [];
  const annexes = [];
  screen.showStamp = (text) => stamps.push(text);
  screen.pulseAnnex = (id, n) => annexes.push([id, n]);
  const state = (players, extra = {}) => ({ game: { players, jackpotPool: 5000, bankDrawsCount: 3, foreclosure: null, ...extra } });
  const ana = { id: 'p0', stateBailoutDebt: 1000, ownedProperties: { national_1: 0 } };
  const dan = { id: 'p1', stateBailoutDebt: 2000, ownedProperties: { national_2: 1 } };

  screen.detectMoments(state([ana, dan], { foreclosure: { buyerId: 'p0', debtorId: 'p1', propertyId: 'national_2', price: 900 } }));
  assert.deepEqual(stamps, [], 'prima randare doar reține starea');
  screen.detectMoments(state([
    { ...ana, stateBailoutDebt: 0, ownedProperties: { national_1: 2, national_2: 1 } },
    { ...dan, stateBailoutDebt: 0, ownedProperties: {} },
  ], { jackpotPool: 0, bankDrawsCount: 0 }));
  assert.deepEqual(stamps, ['EXECUTAT SILIT', 'CREDIT STINS', 'JACKPOT STAT'], 'creditul stins prin executare nu are ștampilă dublă');
  assert.deepEqual(played, ['foreclose', 'loanPaid', 'jackpot']);
  assert.deepEqual(annexes, [['national_1', 2]], 'titlul preluat prin executare nu e anexă nouă');
});
