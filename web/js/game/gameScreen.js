// Ecranul de joc: tabla, zarul, HUD-ul, sertarul cu jucătorii, cartonașul de aterizare, dialogurile
// și orchestrarea (roboții, încheierea automată a turei, salvarea). Port din GameScreen.kt.

import { active, effectiveRent, installmentRate, luxuryThreshold, opponents, rentTaxRate } from '../core/fiscal.js';
import { loanCosts } from '../core/loans.js';
import { weatherLayer } from './tableSurface.js';
import { BoardView } from './board.js';
import { sound } from '../audio.js';
import { storage } from '../storage.js';
import { el, clear, fmt, ecu } from '../ui/dom.js';
import { PAWN_BY_KEY, TILE } from '../core/model.js';
import { calculateRent, nextAnnex, componentSaleValue, wholeSaleValue, holdingsValue } from '../core/actions.js';
import { GameRules } from '../core/rules.js';
import { rollDie } from '../core/dice.js';
import { tileVisual } from './visuals.js';
import { actionArtPath } from '../core/model.js';
import { CardOutcome } from '../core/cards.js';
import { estateTax } from '../core/actions.js';
import { signed } from '../core/market.js';
import { createPropertyScene, previewTitle } from './propertyScene.js';
import { propertyMiniature, PROPERTY_STORIES } from './propertyStories.js';
import { shareText, summarizeMatch } from '../core/matchSummary.js';

// Centrele emblemelor de pe tablă, în coordonate normalizate la lățimea de 1280.
const FACTORY_LABELS = {
  kandia: [422, 705, 27, 22, 'Fabrică de ciocolată și produse zaharoase'],
  unu_iunie: [964, 748, 25, 25, 'Fabrică de tricotaje și confecții'],
  comtim: [920, 137, 26, 24, 'Complex de creștere și industrializare a porcilor'],
  azur: [514, 136, 26, 25, 'Fabrică de lacuri, vopsele și detergenți'],
  umt: [194.5, 508.5, 25, 17, 'Uzinele Mecanice Timișoara'],
  solventul: [281, 650, 27, 20, 'Combinat petrochimic'],
};

function nationalEmblem(prop) {
  const index = Number(prop.id.slice('national_'.length)) - 1;
  return el('span', { class: 'national-emblem', 'aria-hidden': 'true',
    style: { backgroundPosition: `${index / 32 * 100}% center` } });
}

function storyFor(prop) {
  return prop?.national ? [null, prop.history, prop.source] : PROPERTY_STORIES[prop?.id];
}

function propertyPortrait(id, className) {
  const style = propertyMiniature(id);
  if (!style) return null;
  return el('span', { class: `${className} property-miniature`, 'aria-hidden': 'true', style });
}

function nationalCardTable(prop, annex) {
  const tableRow = (label, price, level) => el('tr', null,
    el('th', { scope: 'row', text: label }),
    el('td', { text: price == null ? 'Nestabilit' : ecu(price) }),
    el('td', { text: ecu(calculateRent(prop, level)) }));
  const rows = annex ? [tableRow(annex.name, annex.price, annex.index)] : [
    tableRow('Titlu de proprietate', prop.titlePrice, 0),
    ...prop.annexes.map(a => tableRow(a.name, a.price, a.index)),
  ];
  return el('table', { class: 'national-card-table' },
    el('thead', null, el('tr', null, ...['Proprietate', 'Cost achiziție', 'Chirie totală'].map(
      text => el('th', { scope: 'col', text })))),
    el('tbody', null, ...rows));
}

function factoryCard(prop, annex) {
  const [x, y, width, height, description] = FACTORY_LABELS[prop.id] ?? [];
  const row = (label, value) => el('div', { class: 'factory-card-row' },
    el('span', { text: label }), el('i', { 'aria-hidden': 'true' }),
    el('span', { text: value == null ? 'Nestabilit' : ecu(value) }));
  // Decupajul emblemei din planșa de referință de 1280 × 876.
  const emblem = prop.national ? nationalEmblem(prop) : el('span', { class: 'factory-card-emblem', style: {
    aspectRatio: `${width} / ${height}`,
    backgroundSize: `${128000 / width}% ${87600 / height}%`,
    backgroundPosition: `${100 * (x - width / 2) / (1280 - width)}% ${100 * (y - height / 2) / (876 - height)}%`,
  } });
  return el('article', { class: 'factory-card' + (annex ? ' annex' : ''),
    'aria-label': annex ? `Anexa ${annex.index}: ${annex.name}` : `Titlu de proprietate: ${prop.name}` },
    el('div', { class: 'factory-card-seal' }, emblem),
    el('div', { class: 'factory-card-print' },
      el('strong', { text: prop.name }),
      el('span', { text: description ?? (annex ? `Anexa ${annex.index} din ${prop.annexes.length}` : `${prop.annexes.length} anexe`) }),
      prop.national ? nationalCardTable(prop, annex) : el('div', { class: 'factory-card-values' }, ...(annex ? [
        row(annex.name, annex.price), row('Profit după acțiune', annex.profit),
      ] : [
        row('Valoarea acțiunii', prop.titlePrice),
        ...prop.annexes.map((a) => row(a.name, a.price)),
        row('Taxă după acțiune', prop.titleTax),
      ])),
    ));
}

const DECISION_DIALOGS = ['FORECLOSURE', 'HOUSE_CHOICE', 'HOUSE_RESULT', 'BUY', 'BANK_FEE', 'RENT', 'DEBT', 'LIQUIDATION_HANDOVER', 'HANDOVER'];
const DIE_PIPS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};
const DIE_POS = { fx: 0.63, fy: 0.34 };   // zarul stă în zona liberă din centrul tablei
const DIE2_DX = 0.075;                     // al doilea zar (mod cu două zaruri), lângă primul
const BOT_DELAY_MS = 320;
const ANNEX_TAP_MS = 600;

/** Temele mesei, în ordinea butonului „Masă”, cu numele afișat. */
export const TABLE_THEMES = Object.freeze({
  classic: 'Clasic', wood: 'Lemn închis', modern: 'Modern', office: 'Birou de Stat', neon97: 'Neon ’97',
  lawn: 'Gazon verde', winter: 'Iarnă cu ninsoare', autumn: 'Toamnă cu frunze',
});   // al doilea tap mai rapid de atât pe un buton de anexă e ignorat
const PLAYER_CARD_SHOW_MS = 8000;
const CARD_SHOW_MS = 2200;   // cât stă pe ecran cartonașul tras de un robot (apăsat = se închide imediat)
const SKIP_SHOW_MS = 1100;   // cât stă vizibil bannerul „staționează” al unui robot, ca să-l vezi
const RENT_POPUP_MS = 10000;
const END_DELAY_MS = 320;
const DEVELOPED_PROPERTY_DELAY_MS = 100;
const END_DELAY_SKIP_MS = 1450;
const ROLL_ANIM_MS = 420;
const REROLL_WINDOW_MS = 2000;   // în modul ușor: cât stă zarul la dispoziția omului ca să-l rearunce

// Unghiurile fețelor cubului. Perechile opuse însumează 7.
const DIE_ANGLES = [null, [0, 0], [0, 90], [90, 0], [-90, 0], [0, -90], [0, 180]];

class DieView {
  constructor(root, badge) {
    this.root = root;
    this.badge = badge;
    this.label = root.getAttribute('aria-label');
    this.cube = el('div', { class: 'die-cube', 'aria-hidden': 'true' });
    for (let value = 1; value <= 6; value++) {
      const [x, y] = DIE_ANGLES[value];
      const face = value === 1 ? root.querySelector('.die-face') : el('div', { class: 'die-face' });
      face.style.transform = `rotateX(${x}deg) rotateY(${y}deg) translateZ(calc(var(--die-size) / 2))`;
      for (let i = 0; i < 9; i++) {
        face.append(el('span', { class: DIE_PIPS[value].includes(i) ? 'pip on' : 'pip' }));
      }
      this.cube.append(face);
    }
    root.append(this.cube);
    this.rolling = false;
    this.hideBadge = null;
    this.setFace(1);
  }

  get busy() {
    return this.rolling;
  }

  orientation(v, turns = 0) {
    const [x, y] = DIE_ANGLES[v];
    const spin = this.badge ? turns : -turns;
    return `rotateX(-12deg) rotateY(-16deg) rotateY(${spin - y}deg) rotateX(${turns - x}deg)`;
  }

  setFace(v) {
    this.value = v;
    this.cube.style.transform = this.orientation(v);
    this.root.setAttribute('aria-label', `${this.label} · ${v}`);
  }

  startRolling(value) {
    if (this.rolling) return;
    this.rolling = true;
    this.root.classList.remove('is-pop', 'is-flash');
    this.root.classList.add('is-rolling');
    this.root.setAttribute('aria-label', this.label);
    if (this.badge) this.badge.hidden = true;
    if (this.root.closest('.effects-off') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Pentru oaspete, cubul continuă să se rotească până la răspunsul gazdei.
    this.spin = this.cube.animate?.([
      { transform: this.cube.style.transform },
      { transform: this.orientation(value ?? this.value, 360) },
    ], { duration: ROLL_ANIM_MS, easing: value ? 'cubic-bezier(.15,.55,.42,1)' : 'linear',
      iterations: value ? 1 : Infinity, fill: 'forwards' });
  }

  cancelRoll() {
    this.spin?.cancel();
    this.spin = null;
    this.rolling = false;
    this.root.classList.remove('is-rolling');
  }

  /** @param {string|null} badgeText  ce scrie insigna; null = zarul nu are insignă (al doilea zar) */
  stopRolling(value, badgeText = String(value)) {
    this.cancelRoll();
    this.setFace(value);
    clearTimeout(this.flashTimer);
    this.root.classList.add('is-pop', 'is-flash');
    this.flashTimer = setTimeout(() => this.root.classList.remove('is-flash'), 320);
    if (!this.badge || badgeText == null) return;
    this.badge.textContent = badgeText;
    this.badge.hidden = false;
    clearTimeout(this.hideBadge);
    this.hideBadge = setTimeout(() => (this.badge.hidden = true), 2000);
  }

  setReady(ready, enabled) {
    this.root.classList.toggle('is-ready', ready && enabled);
    this.root.classList.toggle('is-disabled', !enabled);
  }
}

export class GameScreen {
  /**
   * @param {object} o
   * @param {HTMLElement} o.root  secțiunea #scr-game
   * @param {object} o.catalog
   * @param {import('./game.js').Game} o.game
   * @param {import('../online/controller.js').OnlineController|null} o.online
   * @param {() => void} o.onExit
   */
  constructor(o) {
    this.root = o.root;
    this.catalog = o.catalog;
    this.game = o.game;
    this.online = o.online;
    this.onExit = o.onExit;
    this.onRematch = o.onRematch ?? null;   // (lastSetup) => pornește aceeași partidă locală

    this.$ = (id) => document.getElementById(id);
    this.modalRoot = this.$('modal-root');
    this.cardTimer = null;
    this.toastEl = this.$('toast');

    this.viewedId = null;
    this.zoomPreset = 1;
    this.zoomNonce = 0;
    this.stretch = true;
    this.tilt = true;
    this.pawnsBusy = false;
    this.landedTile = null;
    this.sheetProperty = null;
    this.sheetPage = 0;
    this.modalKey = null;
    this.lastShownNonce = 0;
    this.prevMoney = new Map();
    this.shownMoney = new Map();
    this.lastRentN = 0;          // ultima chirie deja arătată (balonul apare o singură dată)
    this.rerollTimer = null;     // fereastra în care zarul stă la dispoziția omului (modul ușor)
    this.rollHold = null;        // zarul așteptat: { values, commit } (al omului sau al robotului ușor)
    this.rollTimers = new Set();
    this.rentIns = [];           // încasările de la robot, afișate în sertar: { pid, amount, until }
    this.botKey = null;
    this.endKey = null;
    this.botTimer = null;
    this.endTimer = null;
    this.clockTimer = null;
    this.unsubs = [];
    this.active = false;
    this.bindDom();
  }

  /* ---------- elemente DOM ---------- */

  bindDom() {
    const $ = this.$;
    this.canvas = $('board');
    this.dieEl = $('die');
    this.dieBadge = $('die-badge');
    this.die = new DieView(this.dieEl, this.dieBadge);
    this.dieEl.addEventListener('click', () => this.onDieTap());
    this.die2El = $('die2');
    this.die2 = new DieView(this.die2El, null);
    this.die2El.addEventListener('click', () => this.onDieTap());

    this.deckMessages = $('deck-messages');
    this.deckNotice = $('deck-notice');
    this.bankInvite = $('bank-invite');
    this.bankInvite.addEventListener('click', () => this.openBankInvite());
    this.board = new BoardView(this.canvas, {
      catalog: this.catalog,
      onTileTap: (i) => this.onTileTap(i),
      onDeckTap: () => this.game.drawCard(),
      onBusyChange: (busy) => this.setPawnsBusy(busy),
      dieBusy: () => this.die.busy,
      onFrame: (b) => this.placeDie(b),
      onArrive: () => this.render(),
    });
    this.board.onStep = () => sound.step();

    $('hud-toggle').addEventListener('click', () => this.toggleDrawer());
    $('zoom-1').addEventListener('click', () => this.setZoom(1));
    $('zoom-2').addEventListener('click', () => this.setZoom(2));
    $('toggle-stretch').addEventListener('click', () => {
      this.stretch = !this.stretch && (this.mareaView ? 'adaptive' : true);
      this.render();
    });
    $('toggle-tilt').addEventListener('click', () => {
      this.tilt = !this.tilt;
      this.render();
    });
    $('test-sound').addEventListener('click', () => {
      sound.unlock();
      sound.coin();
      setTimeout(() => this.toast(`Sunet: ${sound.status()}`), 300);
    });
    $('toggle-sound').addEventListener('click', () => {
      sound.toggle();
      window.dispatchEvent(new Event('sound-changed'));
      this.render();
    });
    $('btn-game-exit').addEventListener('click', () => this.exitToMenu());
    $('btn-abandon').addEventListener('click', () => this.openAbandon());
    $('drawer').addEventListener('pointerdown', () => this.touchDrawer());
    $('btn-bank-balance').addEventListener('click', () => {
      const player = this.loanViewer();
      if (!player?.stateBailoutDebt) return;
      this.repaymentDialogState = [player.id, player.money, player.stateBailoutDebt, this.myTurn].join('|');
      this.openModal('bank:repayment', this.dialogBox({
        title: 'Vrei să rambursezi anticipat creditul?',
        body: [this.loanPanel(player)],
        actions: [el('button', {class:'btn ghost', text:'Închide', onclick:() => { this.closeModal(); this.render(); }})],
      }));
      this.render();
    });
    $('btn-anaf').addEventListener('click', () => this.openAnaf());
    this.tableThemes = Object.keys(TABLE_THEMES);
    this.themeIndex = Math.max(0, this.tableThemes.indexOf(localStorage.getItem('privatizare.tableTheme') || 'classic'));
    const chooseTheme = (index) => {
      this.themeIndex = index;
      localStorage.setItem('privatizare.tableTheme', this.tableThemes[index]);
      this.applyTableTheme();
    };
    this.themeInputs = [$('setup-theme'), $('online-theme')];
    for (const input of this.themeInputs) {
      for (const theme of this.tableThemes) input.append(el('option', { value: theme, text: TABLE_THEMES[theme] }));
      input.addEventListener('change', () => chooseTheme(input.selectedIndex));
    }
    this.applyTableTheme();
    $('table-theme').addEventListener('click', () => chooseTheme((this.themeIndex + 1) % this.tableThemes.length));
    const animationButton = $('btn-property-animations');
    const preference = 'privatizare.propertyAnimations';
    this.propertyAnimations = localStorage.getItem(preference) !== 'off';
    const updateAnimationButton = () => {
      animationButton.textContent = this.propertyAnimations ? 'Stop animații' : 'Pornește animațiile';
    };
    updateAnimationButton();
    animationButton.addEventListener('click', () => {
      this.propertyAnimations = !this.propertyAnimations;
      localStorage.setItem(preference, this.propertyAnimations ? 'on' : 'off');
      updateAnimationButton();
      this.syncPreview();
      if (!this.propertyAnimations) {
        $('scr-game').querySelectorAll('.arrival-effect, .purchase-stamp, .annex-pulse').forEach((node) => node.remove());
      }
    });
    this.effectsEnabled = localStorage.getItem('privatizare.effects') !== 'off';
    const effectsButton = $('toggle-effects');
    const updateEffects = () => {
      this.$('modal-root').classList.toggle('effects-off', !this.effectsEnabled);
      this.$('scr-game').classList.toggle('effects-off', !this.effectsEnabled);
      effectsButton.textContent = `Efecte: ${this.effectsEnabled ? 'pornite' : 'oprite'}`;
    };
    updateEffects();
    effectsButton.addEventListener('click', () => { this.effectsEnabled = !this.effectsEnabled; localStorage.setItem('privatizare.effects', this.effectsEnabled ? 'on' : 'off'); updateEffects(); this.syncPreview(); });
    const videoSound = $('toggle-video-sound');
    const updateVideoSound = () => { videoSound.textContent = `Sunet videoclip: ${localStorage.getItem('privatizare.videoSound') === 'off' ? 'oprit' : 'pornit'}`; };
    updateVideoSound();
    videoSound.addEventListener('click', () => { localStorage.setItem('privatizare.videoSound', localStorage.getItem('privatizare.videoSound') === 'off' ? 'on' : 'off'); updateVideoSound(); });
    $('open-journal').addEventListener('click', () => this.showJournal());
  }

  applyTableTheme() {
    const theme = this.tableThemes[this.themeIndex];
    for (const input of this.themeInputs) input.value = theme;
    const wrap = this.$('board-wrap');
    wrap.dataset.theme = theme;
    this.stopWeather?.();
    this.stopWeather = weatherLayer(wrap, theme, this.board);
    this.board.setTheme(theme);
    this.$('table-theme').textContent = `Masă: ${TABLE_THEMES[theme]}`;
  }

  showJournal() {
    if (this.visibleDialog() || this.game.winnerName) return;
    const history = this.game.game?.history ?? [];
    const node = el('div', { class: 'modal journal-modal', role: 'dialog', 'aria-modal': 'true' },
      el('h3', { text: 'Ce s-a întâmplat?' }),
      history.length ? el('ol', { class: 'journal-list' }, ...history.slice(-50).reverse().map((line) => el('li', { text: line }))) : el('p', { text: 'Nu există încă evenimente.' }),
      el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Închide', onclick: () => this.closeModal() })),
    );
    this.openModal('journal', node);
  }

  /* ---------- ciclu de viață ---------- */

  /** @param {{online?: object|null}} o  controllerul online, dacă jocul e online */
  start({ online = null } = {}) {
    this.active = true;
    this.pawnsBusy = false;
    this.landedTile = null;
    this.dismissedBankInvites = new Set();
    this.bankDialogPlayer = null;
    this.online = online;
    const marea = this.game.expansionBoard;
    if (this.mareaView !== marea) {
      this.mareaView = marea;
      this.stretch = marea ? 'adaptive' : true;
      this.tilt = !marea;
    }
    const humans = (this.game.game?.players ?? []).filter((p) => !p.isBot);
    this.resultPlayerName = this.game.isOnline
      ? humans.find((p) => p.id === this.game.myPlayerId)?.name ?? null
      : humans.length === 1 ? humans[0].name : null;
    this.previousBotProperties = this.botProperties();
    this.lastShownNonce = this.game.rollNonce;
    this.prevMoney = new Map((this.game.game?.players ?? []).map((p) => [p.id, p.money]));
    this.shownMoney = new Map(this.prevMoney);
    this.marketSerial = this.game.game?.market?.serial ?? 0;
    this.marketQueue = [];
    this.visibleMarketNotice = null;
    this.fiscalSerial = this.game.game?.fiscalNotice?.serial ?? 0;
    this.lastDecree = null;
    this.bypassSerial = this.game.game?.bypassNotice?.serial ?? 0;
    this.lastRentN = this.game.lastRent?.n ?? 0;
    this.moments = null;   // prima randare doar reține starea: reluarea nu repetă ștampilele
    this.unsubs.push(this.game.onChange(() => this.render()));
    if (online) this.unsubs.push(online.onChange(() => this.render()));
    this.clockTimer = setInterval(() => this.tickClock(), 1000);
    this.render();
  }

  stop() {
    this.active = false;
    this.board.resetPawns();
    this.preview?.remove();
    this.preview = null;
    for (const [timer, node] of this.fx ?? []) {
      clearTimeout(timer);
      node.remove();
    }
    this.fx?.clear();
    for (const u of this.unsubs) u();
    this.unsubs = [];
    clearTimeout(this.marketTimer);
    this.marketTimer = null;
    this.$('market-banner').hidden = true;
    this.deckNotice.hidden = true;
    clearInterval(this.clockTimer);
    clearTimeout(this.botTimer);
    clearTimeout(this.endTimer);
    this.botKey = null;
    this.endKey = null;
    this.cancelPendingRoll();
    this.closeModal();
    if (this.winVideoPlaying) {
      this.winVideoPlaying = false;
      this.$('win-video').pause();
      this.$('win-overlay').hidden = true;
    }
    this.sheetProperty = null;
  }

  cancelPendingRoll() {
    clearTimeout(this.rerollTimer);
    this.rerollTimer = null;
    this.rollHold = null;
    for (const timer of this.rollTimers) clearTimeout(timer);
    this.rollTimers.clear();
    this.die.cancelRoll();
    this.die2.cancelRoll();
    this.dieBadge.hidden = true;
  }

  /* ---------- utilitare ---------- */

  scheduleRoll(action, delay) {
    const timer = setTimeout(() => {
      this.rollTimers.delete(timer);
      if (this.active) action();
    }, delay);
    this.rollTimers.add(timer);
  }

  get myId() {
    return this.online && this.game.isOnline ? this.game.myPlayerId : null;
  }

  get myTurn() {
    if (!this.game.isOnline) return true;
    return this.game.currentPlayer?.id === this.game.myPlayerId;
  }

  toast(text) {
    this.toastEl.textContent = text;
    this.toastEl.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => (this.toastEl.hidden = true), 2600);
  }

  /** Dialogul care trebuie arătat acum pe acest dispozitiv (online: doar celui vizat). */
  visibleDialog() {
    const g = this.game;
    const d = g.activeDialog;
    if (!d || this.pawnsBusy) return null;
    // o mutare care nu s-a afișat încă (pionul pornește abia acum) nu arată dialogul înainte de sosire
    const moving = g.game.players.some((p) => {
      const a = this.board.anims.get(p.id);
      return !!a && a.target !== p.position;
    });
    if (moving) return null;
    const target = {
      BUY: () => d.offer?.playerId,
      BANK_FEE: () => d.offer?.playerId,
      RENT: () => d.due?.payerId,
      DEBT: () => d.debt?.debtorId,
    }[d.type]?.() ?? g.currentPlayer?.id;
    // deciziile roboților le ia robotul singur: jucătorul nu vede și nu apasă nimic în locul lui
    const botTarget = g.game?.players.find((p) => p.id === target)?.isBot;
    // cartonașul tras de robot se vede tuturor, doar ca informație (nu are buton)
    if (botTarget) return ['CARD', 'HOUSE_RESULT'].includes(d.type) ? d : null;
    if (!g.isOnline) return d;
    return target === g.myPlayerId ? d : null;
  }

  /* ---------- randare ---------- */

  render() {
    if (!this.active || !this.game.game) return;
    const g = this.game;
    const players = g.game.players;
    const current = g.currentPlayer;
    const myId = g.myPlayerId;
    const myTurn = this.myTurn;
    const dialog = this.visibleDialog();
    this.showBotPurchase();

    if (this.viewedId && !players.some((p) => p.id === this.viewedId)) this.viewedId = null;
    const me = players.find((p) => p.id === myId) ?? null;
    const viewed = players.find((p) => p.id === this.viewedId) ?? me ?? current ?? players[0];

    // --- HUD ---
    const dot = this.$('hud-dot');
    dot.style.background = current ? PAWN_BY_KEY[current.color].hex : '#888';
    this.$('hud-turn').textContent = `LA RÂND: ${current?.name ?? '-'}`;
    this.$('hud-arrow').textContent = this.drawerOpen ? '▲ ÎNCHIDE' : '▼ JUCĂTORI';
    this.$('hud-toggle').setAttribute('aria-expanded', String(!!this.drawerOpen));

    const skip = this.$('skip-banner');
    skip.hidden = !g.skipBanner;
    skip.textContent = g.skipBanner ?? '';

    const wait = this.$('wait-banner');
    const drawHint = dialog?.type === 'DRAW' && !g.expansionBoard && myTurn && !g.winnerName
      ? `Atinge pachetul ${g.pendingDraw} de pe tablă ca să tragi un cartonaș`
      : null;
    const waitText = g.isOnline && !myTurn ? `Așteaptă: ${current?.name ?? ''} își joacă tura…` : drawHint;
    wait.hidden = !waitText;
    wait.textContent = waitText ?? '';

    // --- zarul ---
    const holding = !!this.rollHold;   // zarul stă la dispoziția omului (al lui sau al robotului ușor)
    const busyDie = this.pawnsBusy || !!dialog || !!g.winnerName || g.turnAwaitingEnd || (!!current?.isBot && !holding) || (!myTurn && !holding) || this.die.busy;
    this.die.setReady(!busyDie, !busyDie);
    this.die2El.hidden = g.diceCount !== 2;
    this.die2.setReady(!busyDie, !busyDie);
    if (g.rollNonce !== this.lastShownNonce) {
      this.lastShownNonce = g.rollNonce;
      this.showRoll(g.lastDice);
    }

    // --- tabla ---
    const focusIndex = current?.position ?? null;
    const propertyTiles = {};
    this.catalog.board.forEach((t, i) => {
      if (t.type === TILE.PROPERTY) propertyTiles[t.propertyId] = i;
    });
    this.board.setLayout(g.boardLayout ?? 'old');   // tabla partidei (salvată în joc)
    // căsuța unde urmează să ajungă pionul pulsează din clipa în care s-a aruncat zarul
    if (this.board.model.activePlayerId !== current?.id) this.landedTile = null;
    const moving = current ? this.board.anims.get(current.id) : null;
    if (current && moving && moving.target !== current.position) {
      this.landedTile = current.position >= 0 ? current.position : this.rechematTile();
    }
    // cât timp zarul stă la dispoziție, căsuța unde ajunge pionul pulsează deja (înainte de mutare)
    const previewTile = this.rollHold && current ? this.previewIndex(current, this.rollHold.values) : null;
    this.board.setModel({
      players,
      activePlayerId: current?.id ?? null,
      landedTile: previewTile ?? this.landedTile,
      highlightColor: current ? PAWN_BY_KEY[current.color].hex : '#ffd54f',
      drawKind: dialog?.type === 'DRAW' && !g.expansionBoard && myTurn && !current?.isBot ? dialog.kind.toLowerCase() : null,
      propertyTiles,
      marketPrices: g.marketPrices(),
      stretch: this.stretch,
      tilt: this.tilt,
      zoomPreset: this.zoomPreset,
      zoomNonce: this.zoomNonce,
      focusIndex,
    });

    // --- bani: după tabla de mai sus, care știe dacă pionul e încă în drum ---
    const shown = this.syncShownMoney(players);
    const urgentNotices = [];
    const bypass = g.game.bypassNotice;
    if (bypass && bypass.serial > this.bypassSerial) {
      this.bypassSerial = bypass.serial;
      urgentNotices.unshift(bypass);
    }
    const decree = g.game.activeEmergencyDecree;

    const previousDecree = this.lastDecree;
    this.lastDecree = decree?.id;
    const notice = g.game.fiscalNotice;
    if (notice && notice.serial > this.fiscalSerial) {
      this.fiscalSerial = notice.serial;
      urgentNotices.unshift({...notice, kind:'fiscal'});
      if (notice.text?.startsWith('Flagrant ANAF!')) {
        sound.anaf();
        this.showStamp('FLAGRANT ANAF', 'anaf');
      } else if (notice.text?.includes('Amendă de 15.000')) sound.anaf();
    }
    if (decree && decree.id !== previousDecree) {
      urgentNotices.unshift({kind:'decree', title:decree.title, text:decree.description});
      sound.decree();
    }
    this.detectMoments(g);
    if (urgentNotices.length) {
      const currentKind = this.visibleMarketNotice?.kind;
      const interrupt = currentKind !== 'decree' && (currentKind !== 'rate' || urgentNotices[0].kind === 'decree');
      if (interrupt && currentKind === 'rate') this.marketQueue.unshift(this.visibleMarketNotice);
      this.marketQueue.unshift(...urgentNotices);
      if (interrupt) {
        clearTimeout(this.marketTimer);
        this.showMarketNotice();
      }
    }
    this.renderMarket(g.game.market);
    const money = this.$('hud-money');
    clear(money);
    for (const p of players) {
      const rate = p.rataInflatieJucator ?? 0;
      money.append(el('span', { title: p.name }, el('i', { style: { background: PAWN_BY_KEY[p.color].hex } }),
        fmt(shown.get(p.id)), g.game.market ? el('b', {
          class: rate < 0 ? 'rate-low' : rate > 0 ? 'rate-high' : '', text: signed(rate),
          'aria-label': `Rata lui ${p.name}: ${signed(rate)}`,
        }) : null));
    }

    if (g.boardLayout === 'national') money.append(el('span', { text: `Fond Stat: ${fmt(g.game.jackpotPool)} ECU` }));

    if (decree) money.append(el('span',{title:decree.description,text:`${decree.title} · ${decree.roundsRemaining}/2`}));
    // --- drawer ---
    this.renderDrawer(viewed, me, current, dialog);
    this.$('btn-property-animations').hidden = g.isOver || this.modalKey === 'abandon';
    const anaf = this.$('btn-anaf');
    anaf.hidden = g.boardLayout !== 'national' || g.isOver;
    anaf.disabled = !this.myTurn || !current || current.isBot || !!g.activeDialog || this.modalKey === 'abandon';
    this.$('btn-abandon').hidden = g.isOver || this.modalKey === 'abandon';
    for (const p of players) {
      if (p.money >= 10000) this.dismissedBankInvites.delete(p.id);
    }
    const eligible = g.boardLayout === 'national' && current && !current.isBot && this.myTurn &&
      !g.isOver && !g.activeDialog && current.money < 10000 && !current.stateBailoutDebt;
    if (this.modalKey === 'bank:repayment') {
      const viewer = this.loanViewer();
      if (!viewer || g.isOver || this.repaymentDialogState !== [viewer.id, viewer.money, viewer.stateBailoutDebt, this.myTurn].join('|')) this.closeModal();
    } else if (this.modalKey?.startsWith('bank:') && (!eligible || current.id !== this.bankDialogPlayer)) this.closeModal();
    if (this.modalKey !== 'abandon') this.renderDialog(dialog);
    const loanViewer = this.loanViewer();
    const balance = this.$('btn-bank-balance');
    balance.hidden = !loanViewer?.stateBailoutDebt || g.isOver;
    if (!balance.hidden) {
      balance.textContent = `Bancă −${ecu(loanViewer.stateBailoutDebt)}`;
      balance.disabled = !!dialog || !!this.modalKey;
    }
    this.bankInvite.hidden = !eligible || this.pawnsBusy || !!this.modalKey || this.dismissedBankInvites.has(current.id);
    this.renderWinner();
    if (this.sheetProperty && !dialog && !g.winnerName) this.renderSheet(false);
    else if (this.sheetProperty) this.closeSheet();
    this.syncPreview();
    this.renderMoneyChanges(players);
    this.pump();
    this.saveLocal();
  }

  renderMarket(market) {
    if (!market || market.serial <= this.marketSerial) return;
    if (localStorage.getItem('privatizare.marketBanner') !== 'off') {
      this.marketQueue.push(...market.notices.filter(n => n.serial > this.marketSerial).map(n => ({...n, kind:'rate'})));
    }
    this.marketSerial = market.serial;
    if (!this.marketTimer) this.showMarketNotice();
  }

  showMarketNotice() {
    const banner = this.$('market-banner');
    const notice = this.marketQueue.shift();
    this.visibleMarketNotice = notice;
    const onBoard = ['decree', 'rate', 'fiscal'].includes(notice?.kind);
    banner.hidden = !notice || onBoard;
    this.deckNotice.hidden = !onBoard;
    this.board.wake();   // caseta de sub teanc se poziționează la cadrul următor
    this.marketTimer = null;
    if (!notice) return;
    const decree = notice.kind === 'decree';
    // „Ediție specială”: clasa se pune din nou, ca animația de apariție să ruleze la fiecare OUG
    this.deckNotice.classList.remove('decree');
    if (decree) void this.deckNotice.offsetWidth;
    this.deckNotice.classList.toggle('decree', decree);
    if (decree) {
      this.deckNotice.replaceChildren(el('article', {},
        el('h2', {text:notice.title}), el('p', {text:notice.text})));
    } else {
      (onBoard ? this.deckNotice : banner).textContent = notice.text;
    }
    const duration = decree ? 15000 : notice.kind === 'rate' ? 12000 : 5000;
    this.marketTimer = setTimeout(() => this.showMarketNotice(), duration);
  }

  renderDrawer(viewed, me, current, dialog) {
    const g = this.game;
    const players = g.game.players;
    const dp = this.$('drawer-players');
    clear(dp);
    for (const p of players) {
      const row = el('span', {}, el('i', { style: { background: PAWN_BY_KEY[p.color].hex } }), `${p.name}: ${ecu(this.shownMoney.get(p.id) ?? p.money)}, ${Object.keys(p.ownedProperties).length} firme`);
      for (const r of this.rentIns) if (r.pid === p.id && r.until > Date.now()) row.append(el('b', { class: 'rent-in', text: `+${fmt(r.amount)}` }));
      dp.append(row);
    }
    const boardSizing = this.stretch === 'adaptive' ? 'adaptată ecranului'
      : this.stretch ? 'pe tot ecranul' : 'proporțională';
    this.$('toggle-stretch').textContent = `Tablă: ${boardSizing}`;
    this.$('toggle-tilt').textContent = this.tilt ? 'Înclinare: pornit' : 'Înclinare: oprit';
    this.$('toggle-sound').textContent = sound.enabled ? 'Sunet: pornit' : 'Sunet: oprit';
    this.$('zoom-1').classList.toggle('chip-on', this.zoomPreset === 1);
    this.$('zoom-2').classList.toggle('chip-on', this.zoomPreset === 2);
    this.$('btn-game-exit').textContent = g.isOnline ? 'Părăsește masa' : 'Ieșire în meniu';

    const tabs = this.$('drawer-tabs');
    clear(tabs);
    for (const p of players) {
      tabs.append(el('button', {
        class: `btn ghost small ${viewed.id === p.id ? 'chip-on' : ''}`,
        type: 'button',
        onclick: () => {
          this.viewedId = p.id;
          this.touchDrawer();
          this.render();
        },
      }, el('i', { style: { display: 'inline-block', width: '10px', height: '10px', borderRadius: '50%', background: PAWN_BY_KEY[p.color].hex, marginRight: '6px' } }), p.name));
    }

    // portofoliu: detaliat doar pentru jucătorul la rând (online: doar pentru propriile firme)
    const detailed = g.isOnline ? viewed.id === g.myPlayerId : !!current && viewed.id === current.id;
    const sellMode = detailed && dialog?.type === 'DEBT' && dialog.debt.debtorId === viewed.id;
    const landed = g.landedPropertyId(viewed.id);
    const canBuyAnnexFor = !active(g.game,'construction_freeze') && !dialog && g.turnAwaitingEnd && this.myTurn && current?.id === viewed.id && landed && viewed.ownedProperties[landed] !== undefined
      ? landed
      : null;
    // lista de firme apare doar când jucătorul trebuie să aleagă (vânzare la datorie, anexă); altfel doar jurnalul
    if (sellMode || canBuyAnnexFor) this.renderPortfolio(viewed, detailed, canBuyAnnexFor, sellMode);
    else clear(this.$('portfolio'));

    if (!dialog && (viewed.stateBailoutDebt > 0 || (detailed && !viewed.isBot && g.bankClient()?.id === viewed.id))) {
      this.$('portfolio').append(this.loanPanel(viewed));
    }

    // jurnalul fiecărui jucător: rândurile care îl privesc (numele lui apare în text)
    this.$('history-label').textContent = `Jurnalul lui ${viewed.name}`;
    const hist = this.$('history');
    clear(hist);
    for (const line of g.game.history) {
      if (line.includes(viewed.name)) hist.append(el('li', { text: line }));
    }
  }

  renderPortfolio(viewed, detailed, canBuyAnnexFor, sellMode) {
    const g = this.game;
    const box = this.$('portfolio');
    clear(box);
    const actions = this.catalog.actions;
    box.append(el('p', { class: 'drawer-label', text: `Portofoliul lui ${viewed.name}` }));
    const owned = Object.entries(viewed.ownedProperties);
    if (owned.length === 0) {
      box.append(el('p', { class: 'prop-empty', text: 'Nicio firmă deținută încă.' }));
      return;
    }
    for (const [propId, level] of owned) {
      const prop = actions[propId];
      const row = el('div', { class: 'prop-row' },
        propertyPortrait(propId, 'portfolio-art'),
        el('div', { class: 'grow' },
          el('div', { class: 'name', text: prop.name }),
          el('div', { class: 'sub', text: level === 0 ? 'Titlu de proprietate' : `Titlu + ${level} ${level === 1 ? 'anexă' : 'anexe'}` }),
        ),
        el('button', { class: 'btn ghost small', type: 'button', text: 'Fișă', onclick: () => this.openSheet(propId) }),
      );
      box.append(row);
      if (detailed) {
        for (const annex of prop.annexes) {
          const owned2 = annex.index <= level;
          const label = annex.name ? `Anexa ${annex.index} · ${annex.name}` : `Anexa ${annex.index}`;
          box.append(el('div', { class: 'annex-line' },
            prop.national ? `${label} · cost ${ecu(owned2 ? viewed.paidPrices?.[prop.id]?.[annex.index] ?? annex.price : g.priceFor(prop, annex.index, viewed))} · chirie totală ${ecu(effectiveRent(g.game,prop, annex.index))}` : owned2 ? `${label}: profit +${fmt(annex.profit)} ECU (deținută)` : `${label}: de cumpărat (${fmt(annex.price)} ECU)`));
        }
        if (canBuyAnnexFor === propId) {
          const next = nextAnnex(prop, level);
          if (next) {
            box.append(el('div', { class: 'annex-line' }, el('button', {
              class: 'btn yellow small', type: 'button',
              text: `EXTINDE / CUMPĂRĂ ANEXA ${next.index} — ${fmt(g.priceFor(prop, next.index))} ECU`,
              onclick: () => this.buyAnnexTap(propId),
            })));
          }
        }
        if (sellMode) {
          const btns = [];
          if (level > 0) btns.push(el('button', { class: 'btn ghost small', type: 'button', text: `Vinde anexa ${level}`, onclick: () => this.game.settleDebt([{ propertyId: propId, annexIndex: level }]) }));
          btns.push(el('button', { class: 'btn ghost small', type: 'button', text: level === 0 ? 'Vinde titlul' : 'Vinde întreaga acțiune', onclick: () => this.game.settleDebt([{ propertyId: propId, annexIndex: null }]) }));
          box.append(el('div', { class: 'annex-line' }, ...btns));
        }
      } else {
        box.append(el('div', { class: 'locked', text: 'Anexe și chirie: confidențiale' }));
      }
    }
  }

  /* ---------- zar ---------- */

  placeDie(b) {
    if (this.preview) {
      const deck = this.catalog.decks.loto;
      const pos = b.toScreen(deck.x + deck.w / 2, deck.y + deck.h / 2);
      this.preview.style.left = `${pos.x}px`;
      this.preview.style.top = `${pos.y}px`;
    }
    if (!this.bankInvite.hidden || !this.deckNotice.hidden) {
      const deck = this.catalog.decks.loto;
      const point = b.toScreen(deck.x + deck.w / 2, deck.y + deck.h);
      const edge = b.toScreen(deck.x, deck.y + deck.h);
      this.deckMessages.style.width = `${Math.abs(point.x - edge.x) * 2}px`;
      this.deckMessages.style.left = `${point.x}px`;
      this.deckMessages.style.top = `${point.y + 6}px`;
    }
    const p = b.toScreen(DIE_POS.fx, DIE_POS.fy);
    this.dieEl.style.left = `${p.x}px`;
    this.dieEl.style.top = `${p.y}px`;
    this.dieBadge.style.left = `${p.x}px`;
    this.dieBadge.style.top = `${p.y}px`;
    const p2 = b.toScreen(DIE_POS.fx + DIE2_DX, DIE_POS.fy);
    this.die2El.style.left = `${p2.x}px`;
    this.die2El.style.top = `${p2.y}px`;
  }

  /** Oprește zarele pe valorile oficiale; la două zaruri, insigna arată suma. */
  settleDice(values) {
    const [v1, v2] = values;
    this.die.stopRolling(v1, v2 == null ? String(v1) : String(v1 + v2));
    if (v2 != null) this.die2.stopRolling(v2, null);
  }

  /** Arată o aruncare: zarele se rostogolesc și se opresc pe valorile oficiale. */
  showRoll(values) {
    if (!values?.length) return;
    sound.dice();
    if (this.die.busy) {
      this.settleDice(values);
    } else {
      this.die.startRolling(values[0]);
      if (values[1] != null) this.die2.startRolling(values[1]);
      this.scheduleRoll(() => this.settleDice(values), ROLL_ANIM_MS);
    }
    this.pump();
  }

  onDieTap() {
    const g = this.game;
    if (this.die.busy || this.pawnsBusy) return;
    if (this.rollHold) { this.rerollHeld(); return; }   // zarul stă la dispoziție: îl rearuncă
    if (!this.dieEnabled()) return;
    sound.unlock();
    sound.dice();
    const values = Array.from({ length: g.diceCount === 2 ? 2 : 1 }, () => rollDie());
    this.die.startRolling(g.isGuest ? null : values[0]);
    if (values[1] != null) this.die2.startRolling(g.isGuest ? null : values[1]);
    if (g.isGuest) {
      // oaspetele așteaptă zarul oficial de la gazdă: rostogolirea ține până sosește starea
      const nonce = g.rollNonce;
      g.roll(values);
      this.scheduleRoll(() => {
        if (this.die.busy && g.rollNonce === nonce) {
          this.settleDice(values.map((value, index) => g.lastDice[index] ?? value));
          this.pump();
        }
      }, 6000);
      return;
    }
    this.scheduleRoll(() => {
      this.settleDice(values);
      if (g.easyMode) this.holdRoll(values, 'Nu-ți place? Atinge zarul ca să rearunci');
      else this.commitRoll(values);
    }, ROLL_ANIM_MS);
    this.pump();
  }

  /**
   * Modul ușor: zarul stă la dispoziția omului REROLL_WINDOW_MS. Fiecare atingere îl rearunca
   * (de câte ori vrea); dacă nu mai atinge, aruncarea se aplică.
   */
  holdRoll(values, hint) {
    const target = this.previewIndex(this.game.currentPlayer, values);
    const where = target == null ? '' : ` Ajungi la: ${this.tileName(target)}.`;
    this.toast(`${hint}${where}`);
    this.rollHold = { values };
    clearTimeout(this.rerollTimer);
    this.rerollTimer = setTimeout(() => {
      this.rerollTimer = null;
      this.rollHold = null;
      this.commitRoll(values);
    }, REROLL_WINDOW_MS);
    this.render();
  }

  /** O atingere în fereastra de reroll: zarul se rearunca, iar fereastra se redeschide cu noile valori. */
  rerollHeld() {
    const g = this.game;
    clearTimeout(this.rerollTimer);
    this.rerollTimer = null;
    this.rollHold = null;
    sound.unlock();
    sound.dice();
    const values = Array.from({ length: g.diceCount === 2 ? 2 : 1 }, () => rollDie());
    this.die.startRolling(values[0]);
    if (values[1] != null) this.die2.startRolling(values[1]);
    this.scheduleRoll(() => {
      this.settleDice(values);
      this.holdRoll(values, 'Rearuncat. Atinge din nou dacă nu-ți place');
    }, ROLL_ANIM_MS);
    this.pump();
  }

  /** Robotul ușor aruncă, dar zarul lui stă la dispoziția omului ca să-l rearunce. */
  startBotRoll() {
    const g = this.game;
    const values = g.easyBotRoll(g.currentPlayer);
    sound.dice();
    this.die.startRolling(values[0]);
    if (values[1] != null) this.die2.startRolling(values[1]);
    this.scheduleRoll(() => {
      this.settleDice(values);
      this.holdRoll(values, 'Robotul a dat. Nu-ți place? Atinge zarul ca să-l rearunci');
    }, ROLL_ANIM_MS);
    this.pump();
  }

  /** Căsuța pe care ajunge pionul cu valorile date (aceeași regulă ca la mutare), sau null. */
  previewIndex(player, values) {
    if (!player || player.position < 0 || player.skipTurns > 0) return null;
    const steps = values.reduce((a, b) => a + b, 0);
    return (player.position + steps) % this.catalog.board.length;
  }

  tileName(index) {
    const tile = this.catalog.board[index];
    if (!tile) return '';
    if (tile.type === TILE.PROPERTY) return this.catalog.actions[tile.propertyId]?.name ?? '';
    return tileVisual(tile, this.catalog.actions).shortName;
  }

  /** Aruncarea oficială: pionul pornește după ce zarul a fost citit. */
  commitRoll(values) {
    this.lastShownNonce = this.game.rollNonce + 1;   // aruncarea locală nu se mai animă a doua oară
    this.game.roll(values);
  }

  dieEnabled() {
    const g = this.game;
    const dialog = g.activeDialog;
    const current = g.currentPlayer;
    return !(dialog || g.winnerName || g.turnAwaitingEnd || current?.isBot || !this.myTurn);
  }

  /* ---------- tablă ---------- */

  onTileTap(index) {
    const tile = this.catalog.board[index];
    if (!tile || tile.type !== TILE.PROPERTY) return;
    if (this.visibleDialog() || this.game.winnerName) return;
    this.openSheet(tile.propertyId);
  }

  /** Tabla pentru partida care începe ('old' sau 'new'). */
  setLayout(name) {
    this.board.setLayout(name);
  }

  setZoom(preset) {
    this.zoomPreset = preset;
    this.zoomNonce++;
    this.render();
  }

  setPawnsBusy(busy) {
    const was = this.pawnsBusy;
    this.pawnsBusy = busy;
    if (was && !busy) this.onPawnsSettled();
    this.render();
  }

  /** Căsuța RECHEMAT URGENT (unde ajunge pionul înainte să fie trimis la START). */
  rechematTile() {
    return this.catalog.board.findIndex((t) => t.type === TILE.RECHEMAT);
  }

  /** Marchează sosirea pionului și animă proprietatea de pe tablă. */
  onPawnsSettled() {
    const p = this.game.currentPlayer;
    if (!p) return;
    this.landedTile = p.position >= 0 ? p.position : this.rechematTile();
  }

  get filmsEnabled() {
    return this.propertyAnimations && this.effectsEnabled && !this.board.reducedMotion?.matches;
  }

  // La alt jucător sau robot, oferta nu are modal local. Filmul ocupă doar teancul inactiv.
  syncPreview() {
    const g = this.game;
    const id = this.filmsEnabled && this.active && !g.isOver && (g.currentPlayer?.isBot || !this.myTurn)
      ? previewTitle(g.game, g.activeDialog) : null;
    if (this.preview?.dataset.id === id && this.preview.isConnected) return;
    this.preview?.remove();
    this.preview = null;
    if (!id) return;
    const film = createPropertyScene(id);
    if (!film) return;
    this.preview = el('div', { class: 'arrival-effect' }, film, el('strong', { text: this.catalog.actions[id].name }));
    this.preview.dataset.id = id;
    this.$('board-wrap').append(this.preview);
    this.board.wake();
  }

  flyMoney(from, to) {
    if (!this.effectsEnabled || !from || !to) return;
    const token = el('span', { class: 'flying-bill', 'aria-hidden': 'true' });
    token.style.setProperty('--from-x', `${from.x}px`);
    token.style.setProperty('--from-y', `${from.y}px`);
    token.style.setProperty('--to-x', `${to.x}px`);
    token.style.setProperty('--to-y', `${to.y}px`);
    this.addFx(token, 950, this.$('board-wrap'));
  }

  playerPoint(player) {
    if (!player) return null;
    const pos = player.position < 0 ? this.catalog.startMarker : this.catalog.positions[player.position];
    return pos ? this.board.toScreen(pos[0], pos[1]) : null;
  }

  bankPoint() {
    const index = this.catalog.board.findIndex((tile) => tile.type === TILE.BANK);
    const pos = this.catalog.positions[index];
    return pos ? this.board.toScreen(pos[0], pos[1]) : null;
  }

  showPurchaseStamp() {
    this.showStamp('PRIVATIZAT');
  }

  /** Efect temporar; se șterge la expirare sau la stop(). */
  addFx(node, ms, parent = this.$('scr-game')) {
    this.fx ??= new Map();
    parent.append(node);
    const timer = setTimeout(() => {
      node.remove();
      this.fx.delete(timer);
    }, ms);
    this.fx.set(timer, node);
    return node;
  }

  /** Ștampilă pe ecran (PRIVATIZAT, FLAGRANT ANAF, EXECUTAT SILIT, CREDIT STINS, JACKPOT STAT). */
  showStamp(text, kind = '') {
    if (!this.propertyAnimations || !this.effectsEnabled) return;
    const stamp = el('div', { class: `purchase-stamp ${kind ? `stamp-${kind}` : ''}`, 'aria-hidden': 'true', text });
    this.addFx(stamp, kind ? 1350 : 1100);
  }

  /** „+1 ANEXĂ” deasupra căsuței proprietății. */
  pulseAnnex(propertyId, added) {
    if (!this.propertyAnimations || !this.effectsEnabled) return;
    const index = this.catalog.board.findIndex((t) => t.type === TILE.PROPERTY && t.propertyId === propertyId);
    const position = this.catalog.positions[index];
    if (!position) return;
    const pos = this.board.toScreen(position[0], position[1]);
    const badge = el('span', { class: 'annex-pulse', 'aria-hidden': 'true', text: `+${added} ${added === 1 ? 'ANEXĂ' : 'ANEXE'}` });
    badge.style.left = `${pos.x}px`;
    badge.style.top = `${pos.y}px`;
    this.addFx(badge, 1300, this.$('board-wrap'));
  }

  /** Momente-cheie din diferența față de randarea anterioară: anexă, credit stins, executare, jackpot. */
  detectMoments(g) {
    const now = {
      players: new Map(g.game.players.map((p) => [p.id, p])),
      foreclosure: g.game.foreclosure ?? null,
      jackpotPool: g.game.jackpotPool ?? 0,
      bankDrawsCount: g.game.bankDrawsCount ?? null,
    };
    const before = this.moments;
    this.moments = now;
    if (!before) return;
    const fc = before.foreclosure;
    const executed = fc && !now.foreclosure && now.players.get(fc.buyerId)?.ownedProperties?.[fc.propertyId] != null
      && now.players.get(fc.debtorId)?.ownedProperties?.[fc.propertyId] == null;
    if (executed) {
      sound.foreclose();
      this.showStamp('EXECUTAT SILIT', 'foreclose');
    }
    for (const [id, p] of now.players) {
      const old = before.players.get(id);
      if (!old) continue;
      // executarea care stinge creditul are deja ștampila ei
      if (old.stateBailoutDebt > 0 && p.stateBailoutDebt === 0 && !(executed && id === fc.debtorId)) {
        sound.loanPaid();
        this.showStamp('CREDIT STINS', 'loan');
      }
      for (const [propertyId, level] of Object.entries(p.ownedProperties ?? {})) {
        const prev = old.ownedProperties?.[propertyId];
        if (prev != null && level > prev) this.pulseAnnex(propertyId, level - prev);
      }
    }
    if (before.jackpotPool > 0 && now.jackpotPool === 0 && now.bankDrawsCount === 0) {
      sound.jackpot();
      this.showStamp('JACKPOT STAT', 'jackpot');
    }
  }

  botProperties() {
    const result = new Map();
    for (const p of this.game.game?.players ?? []) {
      if (!p.isBot) continue;
      for (const [id, level] of Object.entries(p.ownedProperties ?? {})) result.set(`${p.id}:${id}`, level);
    }
    return result;
  }

  showBotPurchase() {
    const before = this.previousBotProperties;
    const after = this.botProperties();
    this.previousBotProperties = after;
    if (!before || !this.propertyAnimations) return;
    for (const p of this.game.game?.players ?? []) {
      if (!p.isBot) continue;
      for (const [id, level] of Object.entries(p.ownedProperties ?? {})) {
        const key = `${p.id}:${id}`;
        const old = before.get(key);
        if (old !== undefined && level <= old) continue;
        this.showPurchaseStamp();
        return;
      }
    }
  }


  /* ---------- sertar ---------- */

  get drawerOpen() {
    return !this.$('drawer').hidden;
  }

  toggleDrawer() {
    const d = this.$('drawer');
    d.hidden = !d.hidden;
    if (!d.hidden) this.touchDrawer();
    this.render();
  }

  /** În modul național, jucătorul închide manual sertarul după operațiunile bancare. */
  touchDrawer() {
    clearTimeout(this.drawerTimer);
    if (this.game.boardLayout === 'national') return;
    this.drawerTimer = setTimeout(() => {
      this.$('drawer').hidden = true;
      this.render();
    }, 4000);
  }

  /* ---------- dialoguri ---------- */

  renderDialog(d) {
    // Tragerea din pachet nu are fereastră: pachetul pulsează pe tablă și se atinge direct.
    // Un modal gol ar acoperi tabla cu fundalul întunecat și ar bloca atingerea pachetului.
    if (!d || (d.type === 'DRAW' && !this.game.manualBankDraw)) {
      if (this.modalKey && this.modalKey.startsWith('dlg:')) this.closeModal();
      return;
    }
    const key = this.dialogKey(d);
    if (key === this.modalKey) return;
    this.sheetProperty = null;   // fișa se închide când apare un dialog de joc
    const tapToDismiss = d.type === 'CARD' && this.game.expansionBoard;
    this.openModal(key, this.buildDialog(d), {
      dismiss: tapToDismiss ? () => this.game.dismissCard() : null,
      delay: tapToDismiss && !this.game.currentPlayer?.isBot ? PLAYER_CARD_SHOW_MS : 0,
    });
    if (d.type === 'CARD') sound.card();
    if (d.type === 'BUY') sound.coin();
    if (d.type === 'DEBT') sound.alert();
  }

  dialogKey(d) {
    const g = this.game;
    const parts = [d.type];
    if (d.type === 'FORECLOSURE') parts.push(d.propertyId ?? '', d.debtorId ?? '');
    if (d.type === 'HOUSE_CHOICE' || d.type === 'HOUSE_RESULT') parts.push(d.playerId ?? '', d.percent ?? '');
    if (d.offer) parts.push(d.offer.propertyId, d.offer.option.type, d.offer.option.annex?.index ?? '', d.offer.playerId);
    if (d.due) parts.push(d.due.propertyId, d.due.amount, d.due.payerId);
    if (d.debt) parts.push(d.debt.debtorId, d.debt.amount, d.debt.creditorId ?? '', d.debt.reason);
    if (d.card) parts.push(d.card.text, d.card.amount ?? '', d.card.cardId ?? '');
    if (d.kind) parts.push(d.kind);
    if (d.debtorName) parts.push(d.debtorName);
    if (d.playerName) parts.push(d.playerName);
    parts.push(g.game.players.length, g.game.players.find((p) => p.id === d.debt?.debtorId)?.money ?? '');
    return `dlg:${parts.join('|')}`;
  }

  buildDialog(d) {
    const g = this.game;
    const btn = (text, cls, onclick, disabled = false) => el('button', { class: `btn ${cls}`, type: 'button', text, onclick, disabled: disabled || undefined });
    switch (d.type) {
      case 'DRAW':
        return this.dialogBox({ title: 'Cartonaș de la BANCĂ', body: [], actions: [btn('Întoarce cartonașul', 'primary', () => g.drawCard())] });
      case 'FORECLOSURE': {
        const debtor = g.game.players.find(p => p.id === d.debtorId);
        const level = debtor.ownedProperties[d.propertyId];
        const annexes = level === 0 ? 'fără anexe' : level === 1 ? 'cu 1 anexă' : `cu ${level} anexe`;
        return this.dialogBox({ title: 'Executare silită', portrait: d.propertyId,
          body: [el('p', { text: `Banca oferă ${g.catalog.actions[d.propertyId].name} ${annexes} din portofoliul lui ${debtor.name}, pentru ${ecu(d.price)}.` })],
          actions: [btn('Cumpără', 'primary', () => g.decideForeclosure(true), g.currentPlayer.money < d.price), btn('Refuză', 'ghost', () => g.decideForeclosure(false))] });
      }
      case 'BUY': {
        const buyer = g.game.players.find((p) => p.id === d.offer.playerId);
        const prop = d.property;
        const isTitle = d.offer.option.type === 'TITLE';
        const price = isTitle ? d.offer.option.price : d.offer.option.annex.price;
        const canAfford = buyer.money >= price;
        const remaining = isTitle ? [] : g.remainingAnnexes();
        const allPrice = remaining.reduce((sum, annex) => sum + annex.price, 0);
        return this.dialogBox({
          className: 'purchase-dialog',
          title: isTitle ? prop.name : `${d.offer.option.annex.name ?? `Anexa ${d.offer.option.annex.index}`} — ${prop.name}`,
          portrait: this.propertyAnimations ? null : prop.id,
          body: [
            this.propertyAnimations ? this.propertyInfo(prop, this.filmsEnabled && previewTitle(g.game, d) === prop.id) : null,
            el('div', { class: 'offer-details' },
              remaining.length > 1 ? el('div', { class: 'rapid-cards' }, ...remaining.map((annex, idx) => { const count = idx + 1; const cost = remaining.slice(0, count).reduce((sum, item) => sum + item.price, 0); return el('div', { class: 'rapid-card' }, el('strong', { text: `${count} ${count === 1 ? 'anexă' : 'anexe'}` }), el('span', { text: `${fmt(cost)} ECU` }), el('span', { text: `Rămân: ${buyer.money >= cost ? fmt(buyer.money - cost) + ' ECU' : 'fonduri insuficiente'}` }), el('span', { text: `Chirie: ${fmt(effectiveRent(g.game,prop, annex.index))} ECU` })); })) : null,
              remaining.length > 1 ? el('p', { class: 'rapid-offer', text: `Mod rapid: ${remaining.length} anexe rămase, în total ${fmt(allPrice)} ECU.` }) : null,
              el('div', { class: 'purchase-summary' },
                el('p', null, 'Cost achiziție', el('strong', { text: ecu(price) })),
                el('p', null, 'Bani disponibili', el('strong', { text: ecu(buyer.money) })),
                el('p', null, 'După achiziție', el('strong', { text: canAfford ? ecu(buyer.money - price) : 'Fonduri insuficiente' })),
                el('p', null, 'Chirie după cumpărare', el('strong', { text: ecu(effectiveRent(g.game, prop, isTitle ? 0 : d.offer.option.annex.index)) })),
              ),
              isTitle ? el('p', { class: 'muted', text: `Dacă refuzi titlul, plătești Băncii chiria de bază de ${fmt(prop.titleTax)} ECU.` }) : null,
              !canAfford ? el('p', { class: 'error', text: 'Fonduri insuficiente pentru cumpărare.' }) : null,
            ),
          ],
          actions: [
            btn('NU', 'ghost', () => this.game.refuseOffer()),
            ...remaining.slice(1).map((_, index) => {
              const count = index + 2;
              const cost = remaining.slice(0, count).reduce((sum, annex) => sum + annex.price, 0);
              const label = count === remaining.length ? 'TOATE ANEXELE' : `${count} ANEXE`;
              return btn(`${label} · ${fmt(cost)} ECU`, 'rapid', () => { if (this.game.buyAnnexes(count)) this.showPurchaseStamp(); }, buyer.money < cost);
            }),
            btn('DA, CUMPĂR', 'primary', () => { this.game.acceptOffer(); this.showPurchaseStamp(); }, !canAfford),
          ],
        });
      }
      case 'HOUSE_CHOICE':
        return this.dialogBox({ title: 'Casa de Odihnă', body: [
          el('p', { text: `Patrimoniul tău la valoarea de bază: ${ecu(d.value)}.` }),
        ], actions: [
          btn(`Stau 3 ture · Impozit fix 1%: ${ecu(estateTax(d.value, 1))}`, 'ghost', () => g.chooseHouse(false)),
          btn(`Bypass imediat — Dau cu zarul · 1–6%: ${ecu(estateTax(d.value, 1))} – ${ecu(estateTax(d.value, 6))}`, 'primary', () => g.chooseHouse(true)),
        ] });
      case 'HOUSE_RESULT':
        return this.dialogBox({ title: 'Zarul de bypass', body: [
          el('div', { class: 'bypass-die', 'aria-label': `Zar: ${d.percent}`, text: ['⚀','⚁','⚂','⚃','⚄','⚅'][d.percent - 1] }),
          el('p', { text: `Impozit pe patrimoniu ${d.percent}% · ${ecu(d.amount)}. ${d.paid ? 'Ai achitat impozitul.' : 'Lichidează bunuri pentru a achita impozitul.'} La următorul tău rând poți pleca.` }),
        ], actions: g.currentPlayer.isBot ? [] : [btn('Continuă', 'primary', () => g.acknowledgeHouse())] });
      case 'BANK_FEE':
        return this.dialogBox({
          title: 'CHIRIE BANCĂ', portrait: d.property.id,
          body: [el('p', { text: `Ai refuzat achiziția. Plătești taxa de ${fmt(d.taxAmount)} ECU către Bancă (${d.property.name}).` })],
          actions: [btn('OK', 'primary', () => this.game.acknowledgeBankFee())],
        });
      case 'RENT': {
        const level = d.owner.ownedProperties[d.property.id] ?? 0;
        const lines = [
          el('p', { text: `Proprietar: ${d.owner.name}. Trebuie să achiți chiria de ${fmt(d.rentAmount)} ECU.` }),
          el('p', { class: 'muted', text: `${d.property.national ? 'Chirie de bază' : 'Taxă titlu'}: ${fmt(d.property.titleTax)} ECU` }),
          ...d.property.annexes.filter((a) => a.index <= level).map((a) => el('p', { class: 'muted', text: `Anexa ${a.index}: +${fmt(a.profit)} ECU` })),
        ];
        if (this.game.boardLayout === 'national') {
          const tax = Math.round(d.rentAmount * rentTaxRate(g.game) / 100);
          const repayment = Math.min(d.owner.stateBailoutDebt ?? 0, Math.round(d.rentAmount * installmentRate(g.game) / 100));
          lines.push(el('p', { text: `${d.owner.name} încasează net ${fmt(d.rentAmount - tax - repayment)} ECU. Impozit ${rentTaxRate(g.game)}% la Fondul de Rezervă al Statului: ${fmt(tax)} ECU.${repayment ? ` Rambursare credit: ${ecu(repayment)}.` : ''}` }));
        }
        return this.dialogBox({
          title: `Ai oprit la ${d.property.name}!`,
          portrait: d.property.id,
          body: lines,
          actions: [btn('PLĂTEȘTE', 'primary', () => this.game.payRent())],
        });
      }
      case 'CARD':
        return this.cardDialog(d.card, !!this.game.currentPlayer?.isBot);
      case 'DEBT':
        return this.liquidationDialog(d.debt);
      case 'LIQUIDATION_HANDOVER':
        return this.dialogBox({
          title: 'Predați dispozitivul',
          body: [el('p', { text: `Atenție: ${d.debtorName} trebuie să își lichideze din active! Predați dispozitivul lui ${d.debtorName} — Apasă când ești gata!` })],
          actions: [btn('SUNT GATA', 'primary', () => this.game.acknowledgeLiquidation())],
        });
      case 'HANDOVER':
        return this.dialogBox({
          title: 'Predați telefonul',
          body: [el('p', { text: `Urmează la rând: ${d.playerName} — Apasă când ești gata!` })],
          actions: [btn('SUNT GATA', 'primary', () => this.game.acknowledgeHandover())],
        });
      default:
        return el('div');
    }
  }

  propertyInfo(prop, animate = false) {
    const story = storyFor(prop);
    if (!story) return null;
    const film = animate ? createPropertyScene(prop.id) : null;
    const history = el('details', { open: !film || !window.matchMedia('(max-height: 600px)').matches },
      el('summary', { class: 'purchase-story-heading', text: 'Despre această acțiune' }),
      el('p', { text: story[1] }),
      el('p', { class: 'purchase-annexes',
        text: `${prop.textOnly ? `${prop.annexes.length} anexe ·` : 'În joc:'} ${prop.annexes.map((a) => a.name).join(' • ')}`,
      }),
      story[2] ? el('a', { href: story[2], target: '_blank', rel: 'noopener noreferrer', text: 'Citește sursa' }) : null,
    );
    return el('section', { class: 'purchase-story' },
      film ?? propertyPortrait(prop.id, 'story-portrait'), history);
  }

  dialogBox({ title, portrait, body, actions, className = '' }) {
    const head = el('h3', null,
      portrait ? propertyPortrait(portrait, 'ico-sm') : null,
      el('span', { text: title }),
    );
    return el('div', { class: className ? `modal ${className}` : 'modal', role: 'dialog', 'aria-modal': 'true' }, head, ...body, el('div', { class: 'actions' }, ...actions));
  }

  cardDialog(card, byBot = false) {
    const art = card.cardId ? this.catalog.cardArt[card.cardId] : null;
    const amountTxt = card.amount != null ? `${card.outcome === CardOutcome.LOSS ? '−' : '+'}${fmt(card.amount)} ECU` : null;
    const outcomeCls = card.outcome === CardOutcome.GAIN ? 'outcome-gain' : card.outcome === CardOutcome.LOSS ? 'outcome-loss' : '';
    // cartonașul se întoarce (animația de la afișare); rezultatul și destinația stau SUB el, nu peste text
    const back = card.kind === 'LOTO' ? 'loto' : 'telex';
    const visual = el('div', { class: `card-flip${art ? '' : ' printed'}` },
      el('div', { class: 'inner' },
        el('img', { class: 'card-back', alt: '', src: `img/deck_back_${back}.webp` }),
        art ? el('img', { class: 'card-img', alt: card.text, src: art })
          : el('div', { class: 'card-text-only', text: card.text }),
      ));
    const result = amountTxt ? el('p', { class: `card-result ${outcomeCls}`, text: amountTxt }) : null;
    const dest = card.destination ? el('p', { class: 'card-note', text: card.destination }) : null;
    // cartonașul robotului se închide la atingere: nu mai aștepți timpul afișării
    const tapAnywhere = this.game.expansionBoard;
    const skip = byBot && !tapAnywhere ? { onclick: () => this.game.dismissCard() } : {};
    return el('div', { class: 'modal wide draw-dialog', role: 'dialog', 'aria-modal': 'true', ...skip },
      el('h3', { text: card.cardId === 'national-jackpot' ? 'FONDUL DE REZERVĂ AL STATULUI (JACKPOT)' : card.kind === 'LOTO' ? 'Cartonaș LOTO' : 'Cartonaș TELEX' }),
      visual,
      result,
      dest,
      byBot
        ? el('p', { class: 'muted', text: 'Robotul a tras cartonașul și îl citește…' })
        : tapAnywhere
          ? el('p', { class: 'muted', text: 'Atinge oriunde pentru a continua.' })
          : null,
      !byBot ? el('div', { class: 'actions' },
        el('button', { class: 'btn primary', type: 'button', text: 'Am înțeles',
          onclick: tapAnywhere ? null : () => this.game.dismissCard() }),
      ) : null,
    );
  }

  openAnaf() {
    const g = this.game;
    const player = g.currentPlayer;
    if (g.boardLayout !== 'national' || g.isOver || !player || player.isBot || !this.myTurn || g.activeDialog || this.modalKey) return;
    const act = target => {
      this.closeModal();
      g.anaf(target);
      this.render();
    };
    this.openModal('anaf', this.dialogBox({title:'ANAF', body:[
      el('p',{text:`Profit net cumulat din chirii: ${ecu(player.cumulativeRentProfit)}. Prag: ${ecu(luxuryThreshold(g.game))}. ${player.luxuryTaxPaid ? 'Taxă achitată.' : ''}`}),
      el('button',{class:'btn primary',text:'Declară și plătește Taxa de Lux (5%)',onclick:()=>act(null)}),
      el('h4',{text:'Raportează un adversar'}),
      ...opponents(g.game,player.id).map(p=>el('button',{class:'btn ghost',onclick:()=>act(p.id)},
        el('img',{class:'ico-sm',src:PAWN_BY_KEY[p.color].img,alt:p.color}), `Sesizează: ${p.name} · ${ecu(p.money)}`))
    ],actions:[el('button',{class:'btn ghost',text:'Închide',onclick:()=>{this.closeModal();this.render();}})]}));
  }

  loanViewer() {
    const g = this.game;
    if (g.boardLayout !== 'national') return null;
    if (g.isOnline) return g.game.players.find(p => p.id === g.myPlayerId);
    const humans = g.game.players.filter(p => !p.isBot);
    return humans.length === 1 ? humans[0] : g.currentPlayer;
  }

  openBankInvite() {
    const g = this.game;
    const player = g.bankClient();
    if (this.bankInvite.hidden || !player || player.id !== g.currentPlayer?.id || !this.myTurn || g.activeDialog) return;
    this.bankDialogPlayer = player.id;
    const close = () => {
      this.dismissedBankInvites.add(player.id);
      this.closeModal();
      this.render();
    };
    const button = (text, handler) => el('button', {class:'btn', type:'button', text, onclick:handler});
    const choose = () => {
      this.loanSelection = 10000;
      this.openModal('bank:amount', this.dialogBox({title:'Credit de la Bancă',
        body:[this.loanPanel(player)], actions:[button('Renunță', close)]}));
    };
    this.openModal('bank:invite', this.dialogBox({title:'Ai nevoie de bani?',
      body:[el('p',{text:`Ai ${ecu(player.money)}. Vrei să ceri o ofertă de credit?`})],
      actions:[button('DA', choose), button('NU', close)]}));
    this.render();
  }

  loanPanel(player) {
    const g = this.game;
    if (player.stateBailoutDebt) {
      const panel = el('div', {},
        el('p', { text: `Credit: ${ecu(player.stateBailoutDebt)} · START ${player.bailoutStartCount}/${player.bailoutDeadlineStarts}${player.bailoutStartCount >= player.bailoutDeadlineStarts ? ' · Restanță' : ''}. Gaj: ${player.stateBailoutCollateral.map(id => g.catalog.actions[id].name).join(', ')}.` }));
      const limit = Math.min(player.money, player.stateBailoutDebt);
      if (player.isBot || !this.myTurn || g.bankClient()?.id !== player.id || limit < 1) return panel;
      const previous = this.repaymentSelection;
      const initial = previous?.id === player.id && previous.debt === player.stateBailoutDebt ? previous.amount : 1000;
      const slider = el('input', {type:'range', min:1, max:limit, step:1, value:Math.min(limit, initial), 'aria-label':'Sumă de rambursat în ECU'});
      const preview = el('span');
      const refresh = () => {
        const amount = Number(slider.value);
        this.repaymentSelection = {id:player.id, debt:player.stateBailoutDebt, amount};
        preview.textContent = `Rambursare: ${ecu(amount)} · Rest de plată: ${ecu(player.stateBailoutDebt - amount)}`;
      };
      slider.addEventListener('input', refresh);
      refresh();
      panel.append(el('label', {}, preview, slider),
        el('button', {class:'btn primary small', text:'Rambursează suma aleasă', onclick:() => g.prepay(Number(slider.value), player.stateBailoutDebt)}),
        el('button', {class:'btn ghost small', text:'Rambursează integral', disabled:limit < player.stateBailoutDebt, onclick:() => g.prepay(player.stateBailoutDebt, player.stateBailoutDebt)}));
      return panel;
    }
    const slider = el('input', { type: 'range', min: 10000, max: 125000, step: 1000, value: this.loanSelection ?? 10000, 'aria-label': 'Suma solicitată în ECU' });
    const label = el('span');
    const feedback = el('p', { 'aria-live': 'polite' });
    const accept = el('button', { class: 'btn primary small' });
    const refresh = () => {
      const amount = Number(slider.value);
      this.loanSelection = amount;
      const quote = g.loanQuote(amount);
      label.textContent = `Credit solicitat: ${ecu(amount)}`;
      if (!quote) return;
      const principal = Math.min(amount, quote.approvedMax);
      feedback.textContent = quote.status === 'denied' ? quote.reason :
        `${quote.status === 'counter' ? 'Suma cerută este respinsă. Contraofertă' : 'Sumă aprobată'}: ${ecu(principal)}. Total de rambursat: ${ecu(loanCosts(principal,g.game).total)}.`;
      accept.textContent = quote.status === 'counter' ? 'Acceptă contraoferta' : 'Contractează creditul';
      accept.disabled = quote.status === 'denied';
      accept.onclick = () => g.borrow(principal);
    };
    slider.addEventListener('input', refresh);
    refresh();
    return el('div', {}, el('label', {}, label, slider), feedback, accept);
  }

  liquidationDialog(debt) {
    const g = this.game;
    const debtor = g.game.players.find((p) => p.id === debt.debtorId);
    if (!debtor) return el('div');
    const creditor = debt.creditorId == null ? 'Băncii' : `jucătorului ${g.game.players.find((p) => p.id === debt.creditorId)?.name ?? debt.creditorId}`;
    const sellable = g.sellableFor(debtor.id);
    const rows = sellable.map((sale) => {
      const prop = this.catalog.actions[sale.propertyId];
      const level = debtor.ownedProperties[sale.propertyId] ?? 0;
      let label;
      let value;
      if (sale.annexIndex != null) {
        const annex = prop.annexes.find((a) => a.index === sale.annexIndex);
        label = `Anexa ${annex.index} la ${prop.name}`;
        value = componentSaleValue(prop, annex.index, debtor);
      } else if (level > 0) {
        label = `Întreaga acțiune ${prop.name} (titlu + ${level} anexe)`;
        value = wholeSaleValue(prop, level, debtor);
      } else {
        label = `Titlul ${prop.name}`;
        value = componentSaleValue(prop, 0, debtor);
      }
      if (debtor.stateBailoutCollateral?.includes(prop.id)) {
        const recovered = Math.min(value, debtor.stateBailoutDebt);
        label += ` · gaj, ${ecu(recovered)} către Bancă`;
        value -= recovered;
      }
      return el('div', { class: 'sell-row' },
        el('span', { class: 'grow', text: `${label} (+${fmt(value)} ECU, ${GameRules.RESALE_RATIO_PERCENT}%)` }),
        el('button', { class: 'btn ghost small', type: 'button', text: 'Vinde', onclick: () => this.game.settleDebt([sale]) }),
      );
    });
    return el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
      el('h3', { text: 'Fonduri insuficiente pentru plată! Lichidați acțiuni sau anexe' }),
      el('p', { text: `${debtor.name} datorează ${fmt(debt.amount)} ECU ${creditor} (${debt.reason}).` }),
      el('p', { text: `Sold lichid: ${fmt(debtor.money)} ECU. Lipsesc: ${fmt(debt.amount - debtor.money)} ECU.` }),
      sellable.length === 0 ? el('p', { class: 'muted', text: 'Nu mai aveți acțiuni de vândut.' }) : null,
      ...(g.boardLayout === 'national' ? [this.loanPanel(debtor)] : []),
      ...rows,
      el('div', { class: 'actions' }, sellable.length === 0
        ? el('button', { class: 'btn danger', type: 'button', text: 'Declară faliment', onclick: () => this.game.settleDebt([]) })
        : null),
    );
  }

  renderWinner() {
    const g = this.game;
    if (!g.winnerName) {
      this.winVideoWatched = false;
      if (this.modalKey === 'winner') this.closeModal();
      return;
    }
    if (this.modalKey === 'winner' || this.winVideoPlaying) return;
    if (!this.winVideoWatched) {
      if (!g.abandonedBy && this.resultPlayerName && this.resultPlayerName !== g.winnerName) {
        this.winVideoWatched = true;
        this.showDefeat();
      } else {
        this.playWinVideo();
      }
      return;
    }
    sound.buy();
    const node = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
      el('h3', { text: g.abandonedBy ? 'Ai pierdut prin abandon' : 'Joc terminat' }),
      el('p', { html: `<strong>Câștigător: ${escapeHtml(g.winnerName)}</strong>` }),
      g.finalRanking.length
        ? el('div', null, el('p', { class: 'muted', text: 'Clasament (bani + acțiuni la 80%):' }), ...g.finalRanking.map((line, i) => el('p', { text: `${i + 1}. ${line}` })))
        : null,
      el('div', { class: 'final-stats' },
        el('h4', { text: 'Statistici la final' }),
        ...g.game.players.map((p) => el('p', { text: `${p.name}: ${fmt(p.money)} ECU lichid + ${fmt(holdingsValue(p, this.catalog.actions))} ECU acțiuni (valoare de răscumpărare)` })),
        (() => { const top = Object.entries(g.game.stats ?? {}).filter(([id]) => this.catalog.actions[id]).sort((a,b) => b[1].collected - a[1].collected)[0]; return top && top[1].collected > 0 ? el('p', { text: `Cea mai profitabilă proprietate: ${this.catalog.actions[top[0]]?.name ?? top[0]} · ${fmt(top[1].collected)} ECU încasați` }) : null; })(),
      ),
      this.matchDossier(),
      el('div', { class: 'actions' },
        el('button', { class: 'btn ghost', type: 'button', text: 'Copiază rezultatul', onclick: () => this.copyResult() }),
        this.canRematch ? el('button', { class: 'btn yellow', type: 'button', text: 'Revanșă', onclick: () => this.rematch() }) : null,
        el('button', { class: 'btn primary', type: 'button', text: 'Meniu', onclick: () => this.exitToMenu() })),
    );
    this.openModal('winner', node);
  }

  matchSummary() {
    const g = this.game;
    return summarizeMatch({
      players: g.game.players, history: g.game.history, stats: g.game.stats, actions: this.catalog.actions,
      jackpotPool: g.game.jackpotPool, winnerName: g.winnerName, boardLayout: g.boardLayout,
    });
  }

  /** „Dosarul Partidei”: titluri satirice și cifrele meciului. */
  matchDossier() {
    const s = this.matchSummary();
    return el('div', { class: 'match-dossier' },
      el('h4', { text: 'Dosarul Partidei' }),
      el('ul', { class: 'dossier-titles' }, ...s.titles.map((t) => el('li', {}, el('strong', { text: t.name }), ` — ${t.title}`))),
      s.national ? el('p', { class: 'muted', text: `Impozite pe chirii: ${fmt(s.taxes)} ECU · Fondul Statului: ${fmt(s.jackpotPool ?? 0)} ECU` }) : null,
      s.national ? el('p', { class: 'muted', text: `OUG-uri emise: ${s.decrees} · Flagrante ANAF: ${s.flagrants}` }) : null,
    );
  }

  copyResult() {
    const text = shareText(this.matchSummary());
    const done = () => this.toast('Rezultat copiat!');
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => this.toast('Nu s-a putut copia rezultatul.'));
    else this.toast('Copierea nu este disponibilă în acest browser.');
  }

  /** Revanșa e doar pentru partidele locale pornite în această sesiune (setările lor sunt cunoscute). */
  get canRematch() {
    return !!this.game.lastSetup && !this.game.isOnline && !this.online && !!this.onRematch;
  }

  rematch() {
    const setup = this.game.lastSetup;
    if (!this.canRematch) return;
    this.stop();
    this.onRematch(setup);
  }

  /** Clipul de victorie se redă pe tot ecranul; apoi apare fereastra cu câștigătorul. */
  showDefeat() {
    this.closeModal();
    const node = el('div', { class: 'modal defeat-modal', role: 'dialog', 'aria-modal': 'true' },
      el('h3', { text: 'De data aceasta ai pierdut' }),
      el('p', { text: `Câștigător: ${this.game.winnerName}` }),
      el('p', { text: 'O nouă partidă, o nouă șansă!' }),
      el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Continuă', onclick: () => { this.closeModal(); this.renderWinner(); } })),
    );
    this.openModal('defeat', node);
  }

  playWinVideo() {
    const overlay = this.$('win-overlay');
    const video = this.$('win-video');
    const retry = this.$('win-play');
    this.closeModal();
    this.winVideoPlaying = true;
    overlay.hidden = false;
    retry.hidden = true;
    video.muted = localStorage.getItem('privatizare.videoSound') === 'off';
    const finish = () => {
      if (!this.winVideoPlaying) return;
      this.winVideoPlaying = false;
      this.winVideoWatched = true;
      video.onended = null;
      video.onerror = null;
      video.pause();
      overlay.hidden = true;
      this.renderWinner();
    };
    video.onended = finish;
    video.onerror = finish;
    this.$('win-skip').onclick = finish;
    retry.onclick = () => {
      retry.hidden = true;
      video.muted = localStorage.getItem('privatizare.videoSound') === 'off';
      video.play().catch(() => { retry.hidden = false; });
    };
    video.currentTime = 0;
    // Browserele pot bloca redarea cu sunet fara o atingere recenta.
    video.play().catch(() => {
      if (!this.winVideoPlaying) return;
      video.muted = true;
      video.play().catch(() => { if (this.winVideoPlaying) retry.hidden = false; });
    });
  }

  /* ---------- fișa acțiunii ---------- */

  /** La dublu-tap, butonul „anexa n+1” apare sub deget după prima cumpărare: îl ignorăm. */
  buyAnnexTap(propertyId) {
    const now = performance.now();
    if (now - (this.lastAnnexTap ?? -Infinity) < ANNEX_TAP_MS) return false;
    this.lastAnnexTap = now;
    this.game.buyNextAnnex(propertyId);
    return true;
  }

  openSheet(propertyId) {
    const g = this.game;
    if (!this.catalog.actions[propertyId]) return;
    if (this.visibleDialog() || g.winnerName) return;
    this.sheetProperty = propertyId;
    this.sheetPage = 0;
    this.renderSheet(true);
  }

  renderSheet(rebuild) {
    const id = this.sheetProperty;
    if (!id) {
      if (this.modalKey?.startsWith('sheet:')) this.closeModal();
      return;
    }
    const g = this.game;
    const prop = this.catalog.actions[id];
    const owner = g.game?.players.find((p) => Object.prototype.hasOwnProperty.call(p.ownedProperties, id)) ?? null;
    const level = owner?.ownedProperties[id] ?? 0;
    const current = g.currentPlayer;
    const dialog = this.visibleDialog();
    const canBuy = !active(g.game, 'construction_freeze') && !dialog && g.turnAwaitingEnd && this.myTurn && current?.id === owner?.id && owner && nextAnnex(prop, level) !== null;
    const next = canBuy ? nextAnnex(prop, level) : null;
    const pages = prop.annexes.length + 1;
    this.sheetPage = Math.min(Math.max(0, this.sheetPage), pages - 1);

    if (rebuild || this.modalKey !== `sheet:${id}`) {
      const art = prop.textOnly
        ? el('div', { class: 'factory-card' })
        : el('img', { alt: prop.name, src: actionArtPath(id, 0) });
      const dots = el('div', { class: 'dots' });
      const prev = el('button', { class: 'btn ghost small', type: 'button', text: '‹', onclick: () => this.turnSheet(-1) });
      const nextBtn = el('button', { class: 'btn ghost small', type: 'button', text: '›', onclick: () => this.turnSheet(1) });
      const buy = el('button', { class: 'btn yellow', type: 'button', id: 'sheet-buy', onclick: () => this.buyAnnexTap(id) });
      const info = el('p', { class: 'muted', id: 'sheet-info' });
      const node = el('div', { class: 'modal wide', role: 'dialog', 'aria-modal': 'true' },
        el('h3', null,
          el('span', { text: prop.name }),
          el('span', { class: 'spacer' }),
          el('button', { class: 'btn ghost small', type: 'button', text: '✕', onclick: () => this.closeSheet() })),
        el('div', { class: 'sheet-pages' }, art),
        el('div', { class: 'sheet-nav' }, prev, dots, nextBtn),
        info,
        this.propertyInfo(prop),
        el('div', { class: 'actions' }, buy),
      );
      this.openModal(`sheet:${id}`, node);
    }
    const modal = this.modalRoot.querySelector('.modal');
    if (!modal) return;
    const annex = this.sheetPage > 0 ? prop.annexes[this.sheetPage - 1] : null;
    if (prop.textOnly) {
      const card = modal.querySelector('.factory-card');
      if (card.dataset.page !== String(this.sheetPage)) {
        const page = factoryCard(prop, annex);
        page.dataset.page = String(this.sheetPage);
        card.replaceWith(page);
      }
    } else {
      const img = modal.querySelector('.sheet-pages img');
      img.src = actionArtPath(id, this.sheetPage);
      img.alt = annex?.name ?? (annex ? `Anexa ${annex.index}` : `Titlu ${prop.name}`);
    }
    const dots = modal.querySelector('.dots');
    clear(dots);
    for (let i = 0; i < pages; i++) dots.append(el('i', { class: i === this.sheetPage ? 'on' : '' }));
    const info = modal.querySelector('#sheet-info');
    const sheetLevel = annex?.index ?? 0;
    const base = annex?.price ?? prop.titlePrice;
    const sheetCost = owner && sheetLevel <= level ? (owner.paidPrices?.[id]?.[sheetLevel] ?? base)
      : !owner || owner.id === current?.id ? g.priceFor(prop, sheetLevel) : base;
    info.textContent = prop.national
      ? (annex ? `Anexa ${annex.index} · Cost ${ecu(sheetCost)} · Chirie totală ${ecu(effectiveRent(g.game,prop, annex.index))}` : `${ecu(sheetCost)} · Chirie de bază ${ecu(effectiveRent(g.game, prop, 0))} · ${owner ? owner.name : 'De vânzare'}`)
      : !annex
      ? `Titlu de proprietate · cost ${fmt(prop.titlePrice)} ECU · taxă ${fmt(prop.titleTax)} ECU` +
        (owner ? ` · proprietar: ${owner.name}` : ' · De vânzare')
      : (() => {
          const own = owner && annex.index <= level;
          const label = prop.textOnly ? 'Cost' : annex.name ?? `Anexa ${annex.index}`;
          return `${label}: ${fmt(annex.price)} ECU · profit +${fmt(annex.profit)} ECU${own ? ' · DEȚINUTĂ' : ''}`;
        })();
    const buy = modal.querySelector('#sheet-buy');
    buy.hidden = !next;
    if (next) buy.disabled = current.money < g.priceFor(prop, next.index);
    if (next) buy.textContent = `CUMPĂRĂ ANEXA ${next.index} — ${fmt(g.priceFor(prop, next.index))} ECU`;
  }

  turnSheet(delta) {
    const id = this.sheetProperty;
    if (!id) return;
    const pages = this.catalog.actions[id].annexes.length + 1;
    this.sheetPage = (this.sheetPage + delta + pages) % pages;
    this.renderSheet(false);
  }

  closeSheet() {
    this.sheetProperty = null;
    this.closeModal();
  }

  /* ---------- modal comun ---------- */

  openModal(key, node, { dismiss = null, delay = 0 } = {}) {
    if (this.modalKey === key) return;
    clearTimeout(this.cardTimer);
    this.cardTimer = null;
    this.modalKey = key;
    clear(this.modalRoot);
    this.modalRoot.append(node);
    this.modalRoot.hidden = false;
    const dismissCurrent = () => {
      if (this.modalKey === key) dismiss?.();
    };
    this.modalRoot.onclick = (e) => {
      if (!this.modalRoot.contains(e.target)) return; // Ignore the click from the dialog just replaced.
      if (dismiss) dismissCurrent();
      else if (e.target === this.modalRoot && key.startsWith('sheet:')) this.closeSheet();
    };
    if (dismiss && delay > 0) this.cardTimer = setTimeout(dismissCurrent, delay);
  }

  closeModal() {
    clearTimeout(this.cardTimer);
    this.cardTimer = null;
    this.modalRoot.onclick = null;
    this.modalKey = null;
    this.modalRoot.hidden = true;
    clear(this.modalRoot);
  }

  /**
   * Banii afișați. O creștere (bancă, START, cartonaș) apare abia când pionul ajunge pe căsuță;
   * o scădere apare imediat. Motorul și starea jocului nu se schimbă: doar afișarea.
   */
  syncShownMoney(players) {
    const out = new Map();
    for (const p of players) {
      const anim = this.board.anims.get(p.id);
      const holding = !!anim && anim.moving && !anim.arrived;
      const before = this.shownMoney.get(p.id);
      const shown = before === undefined || !holding || p.money < before ? p.money : before;
      out.set(p.id, shown);
    }
    this.shownMoney = out;
    return out;
  }

  /** Chiria dintre om și robot: {human, bot, paid}, sau null (între doi oameni sau doi roboți). */
  robotRentParties(rent, players) {
    const payer = players.find((p) => p.id === rent.payerId);
    const owner = players.find((p) => p.id === rent.ownerId);
    if (!payer || !owner || payer.isBot === owner.isBot) return null;
    return payer.isBot ? { human: owner, bot: payer, paid: false } : { human: payer, bot: owner, paid: true };
  }

  /** Omul plătește robotului: roșu sus-dreapta. Robotul îi plătește omului: verde în sertar, lângă numele lui. */
  showRentBalloon({ human, bot, paid }, amount, float) {
    if (paid) {
      const chip = el('span', { class: 'minus rent-payment', text: `Ai plătit ${fmt(amount)} lui ${bot.name}` });
      float.append(chip);
      setTimeout(() => chip.remove(), RENT_POPUP_MS);
      return;
    }
    const now = Date.now();
    this.rentIns = this.rentIns.filter((r) => r.until > now).concat({ pid: human.id, amount, until: now + 3000 });
    // nu deschidem sertarul singur: semnul verde apare doar în zona de bani, ca în restul jocului
    const chip = el('span', { class: 'plus rent-payment', text: `${human.name} +${fmt(amount)} de la ${bot.name}` });
    float.append(chip);
    setTimeout(() => chip.remove(), RENT_POPUP_MS);
    setTimeout(() => this.render(), 3100);   // scoate încasarea din sertar când expiră
    sound.coin();
  }

  renderMoneyChanges(players) {
    const float = this.$('money-float');
    const rent = this.game.lastRent;
    const rentNew = !!rent && rent.n !== this.lastRentN;
    if (rentNew) {
      this.lastRentN = rent.n;
      if (this.effectsEnabled || rent.tax != null) {
        const from = players.find((p) => p.id === rent.payerId)?.name ?? 'Jucător';
        const to = players.find((p) => p.id === rent.ownerId)?.name ?? 'Jucător';
        if (this.effectsEnabled) this.flyMoney(this.playerPoint(players.find((p) => p.id === rent.payerId)), this.playerPoint(players.find((p) => p.id === rent.ownerId)));
        const note = el('span', { class: 'rent-transfer', text: rent.tax == null ? `${from} → ${to} · ${fmt(rent.amount)} ECU` : `${to} încasează net ${fmt(rent.amount)} ECU · ${fmt(rent.tax)} ECU impozit ${rent.taxRate ?? 10}% în Fondul Statului${rent.repayment ? ` · credit −${ecu(rent.repayment)}` : ''}` });
        float.append(note);
        setTimeout(() => note.remove(), RENT_POPUP_MS);
      }
    }
    const robotRent = rentNew ? this.robotRentParties(rent, players) : null;
    if (robotRent) this.showRentBalloon(robotRent, rent.amount + (robotRent.paid ? (rent.tax ?? 0) + (rent.repayment ?? 0) : 0), float);
    for (const p of players) {
      const value = this.shownMoney.get(p.id) ?? p.money;
      const prev = this.prevMoney.get(p.id);
      this.prevMoney.set(p.id, value);
      if (prev == null || prev === value) continue;
      if (robotRent && (p.id === robotRent.human.id || p.id === robotRent.bot.id)) continue;   // balonul de chirie le ține locul
      const diff = value - prev;
      const chip = el('span', { class: diff > 0 ? 'plus' : 'minus', text: `${p.name} ${diff > 0 ? '+' : '−'}${fmt(Math.abs(diff))}` });
      float.append(chip);
      setTimeout(() => chip.remove(), 3000);
      if (diff > 0) {
        const bankCredit = this.game.game.history.slice(-5).some((line) => line.includes(p.name) && line.includes('de la bancă'));
        if (!rentNew && bankCredit) this.flyMoney(this.bankPoint(), this.playerPoint(p));
        sound.coin();
      }
    }
    for (const id of [...this.prevMoney.keys()]) if (!players.some((p) => p.id === id)) this.prevMoney.delete(id);
  }

  /** Ieșirea din joc e blocată cât timp există o decizie obligatorie (cumpărare, chirie, datorie). */
  needsDecision() {
    const d = this.visibleDialog();
    return !!d && DECISION_DIALOGS.includes(d.type);
  }

  /* ---------- orchestrare ---------- */

  /** Programează roboții și încheierea automată a turei. Cheile includ versiunea stării. */
  pump() {
    if (!this.active) return;
    const g = this.game;
    const p = g.currentPlayer;
    const landedId = p && g.turnAwaitingEnd && !g.activeDialog && !g.skipBanner ? g.landedPropertyId(p.id) : null;
    const fullyDeveloped = landedId != null && p.ownedProperties[landedId] === g.catalog.actions[landedId]?.annexes.length;
    const needsAction = g.hasBotAction || g.autoDrawReady;
    const botKey = `${g.version}|${this.pawnsBusy}|${this.die.busy}|${needsAction}`;
    if (botKey !== this.botKey) {
      this.botKey = botKey;
      clearTimeout(this.botTimer);
      this.botTimer = null;
      if (needsAction && !this.pawnsBusy && !this.die.busy) {
        const delay = ['CARD', 'HOUSE_RESULT'].includes(g.activeDialog?.type) ? CARD_SHOW_MS
          : g.skipBanner && g.currentPlayer?.isBot ? SKIP_SHOW_MS
          : fullyDeveloped ? DEVELOPED_PROPERTY_DELAY_MS : BOT_DELAY_MS;
        this.botTimer = setTimeout(() => {
          this.botTimer = null;
          if (this.pawnsBusy || this.die.busy || this.rollHold) return;
          if (g.autoDrawReady) {
            g.drawCard();
            return;
          }
          if (!g.hasBotAction) return;
          const bot = g.currentPlayer;
          // robotul ușor: aruncarea lui stă la dispoziția omului ca să o poată rearunca
          const botRolls = g.easyMode && !g.activeDialog && !g.turnAwaitingEnd && !g.isGuest && !!bot?.easy;
          if (botRolls) this.startBotRoll();
          else g.botNextAction();
        }, delay);
      }
    }

    const bankDrawer = () => g.boardLayout === 'national' && (this.drawerOpen || this.modalKey === 'anaf' || this.modalKey?.startsWith('bank:'));
    const endCond = !bankDrawer() && !this.pawnsBusy && g.turnAwaitingEnd && !g.activeDialog && !g.winnerName && !!p && !p.isBot
      && (!g.isOnline || p.id === g.myPlayerId);
    const endKey = `${g.version}|${this.pawnsBusy}|${endCond}|${g.skipBanner ? 1 : 0}`;
    if (endKey !== this.endKey) {
      this.endKey = endKey;
      clearTimeout(this.endTimer);
      this.endTimer = null;
      if (endCond) {
        this.endTimer = setTimeout(() => {
          this.endTimer = null;
          const q = g.currentPlayer;
          const again = !bankDrawer() && !this.pawnsBusy && g.turnAwaitingEnd && !g.activeDialog && !g.winnerName && !!q && !q.isBot
            && (!g.isOnline || q.id === g.myPlayerId);
          if (again) g.endTurn();
        }, g.skipBanner ? END_DELAY_SKIP_MS : this.bankInvite?.hidden === false ? 5000 : fullyDeveloped ? DEVELOPED_PROPERTY_DELAY_MS : END_DELAY_MS);
      }
    }
  }

  tickClock() {
    const g = this.game;
    const clock = this.$('hud-clock');
    const left = g.timeLeftMs();
    clock.hidden = left == null;
    if (left == null) return;
    const s = Math.floor(left / 1000);
    clock.textContent = `⏱ ${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    clock.classList.toggle('low', s < 60);
    if (left <= 0 && !g.isOnline && !g.isGuest && !g.winnerName) g.timeUp();
  }

  saveLocal() {
    const g = this.game;
    if (g.isOnline || !g.game) return;
    if (g.winnerName) storage.clearGame();
    else storage.saveGame(g.snapshot(), g.timeLeftMs());
  }

  exitToMenu() {
    this.onExit();
  }

  openAbandon() {
    const game = this.game;
    if (game.isOver || this.modalKey === 'abandon') return;
    const humans = (game.game?.players ?? []).filter((player) => !player.isBot);
    let playerId = humans.some((player) => player.id === game.currentPlayer?.id)
      ? game.currentPlayer.id : humans[0]?.id;
    const choose = !game.isOnline && humans.length > 1
      ? el('label', {}, 'Jucătorul care renunță',
        el('select', { onchange: (event) => { playerId = event.target.value; } },
          ...humans.map((player) => el('option', { value: player.id, selected: player.id === playerId, text: player.name }))))
      : null;
    const close = () => { this.closeModal(); this.render(); };
    const confirm = () => {
      this.closeModal();
      if (game.isOnline) this.exitToMenu();
      else {
        this.cancelPendingRoll();
        if (!game.abandon(playerId)) this.render();
      }
    };
    this.sheetProperty = null;
    this.openModal('abandon', el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
      el('h3', { text: 'Ești sigur că vrei să renunți?' }),
      game.isOnline ? el('p', { text: 'Un robot îți va prelua locul cât timp mai rămân jucători la masă.' }) : choose,
      el('div', { class: 'actions' },
        el('button', { class: 'btn primary', type: 'button', text: 'Continuă jocul', onclick: close }),
        el('button', { class: 'btn danger', type: 'button', text: 'Abandon', onclick: confirm }),
      ),
    ));
    this.$('btn-property-animations').hidden = true;
    this.$('btn-abandon').hidden = true;
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

