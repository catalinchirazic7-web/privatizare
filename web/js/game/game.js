// Starea unei partide: rulează TurnEngine și expune dialogurile active. Port din GameViewModel.kt.
// Fiecare metodă care schimbă starea apelează emit(), ca interfața să se redeseneze.

import { active, assessLuxury, finishFiscalTurn, fiscalPlayer, targetAfter, fineReason } from '../core/fiscal.js';
import { evaluateLoanRequest, foreclosureOffer, foreclose, issueLoan, loanFields, reduceLoan } from '../core/loans.js';
import { marketCards, newMarket, purchasePrice } from '../core/market.js';
import { GameRules, distributeStartingMoney } from '../core/rules.js';
import { TurnEngine, debtEquals, newJackpot } from '../core/turnEngine.js';
import { TILE, pieceFields, boardLayoutFor } from '../core/model.js';
import { estateValue, estateTax, netWorth, rankPlayers, nextAnnex } from '../core/actions.js';
import { botFiscalAction, botLoanAmount, botLiquidationSales, botPrepayAmount, ANNEX_KEEP, safetyBuffer } from '../core/botAI.js';
import { catalinDecideBuy, catalinDice } from '../core/catalinAI.js';
import { drawStatus, newDraw, recordRoll } from '../core/turnOrder.js';
import { rollBotDie, rollDie, isLowRoll } from '../core/dice.js';
import { EV } from '../online/protocol.js';

function drawIndex(draw) {
  const { pending, order } = drawStatus(draw);
  return pending?.next ?? order[0];
}

export class Game {
  /**
   * @param {object} catalog  rezultatul loadCatalog()
   * @param {{botDie?: (luck: number) => number, rng?: () => number}} opts
   */
  constructor(catalog, opts = {}) {
    this.catalog = { ...catalog };
    this.classic = { board: catalog.board, actions: catalog.actions, telex: catalog.telex };
    this.botDie = opts.botDie ?? ((luck = 0) => rollBotDie(Math.random, luck));
    this.rng = opts.rng ?? Math.random;
    this.engine = new TurnEngine(this.catalog, this.rng);
    this.listeners = new Set();
    this.version = 0;

    // mod online
    this.myPlayerId = null;
    this.intentSender = null;

    this.game = null;            // { turn, players, bankMoney, history }
    this.currentIndex = 0;
    this.orderDraw = null;
    this.lastDice = [];
    this.rollNonce = 0;
    this.diceCount = 1;       // 1 sau 2 zaruri
    this.easyMode = false;    // în joc e un robot ușor: se poate rearunca zarul
    this.rerolled = false;    // s-a rearuncat deja în tura curentă (omul sau robotul)
    this.lastRent = null;     // ultima chirie plătită: { payerId, ownerId, amount, n }
    this.rapidMode = false;
    this.boardLayout = 'new';
    this.winnerName = null;
    this.abandonedBy = null;

    this.offer = null;           // { playerId, propertyId, option }
    this.feeOffer = null;
    this.rentDue = null;         // { payerId, ownerId, propertyId, amount }
    this.debt = null;            // { debtorId, amount, creditorId, reason }
    this.shownCard = null;       // { kind, text, outcome, amount, destination, cardId }
    this.pendingMove = null;
    this.pendingDraw = null;     // 'LOTO' | 'TELEX'
    this.turnAwaitingEnd = false;
    this.skipBanner = null;
    this.debtAcknowledged = null;
    this.handoverTo = null;

    this.deadlineMs = null;
    this.finalRanking = [];
  }

  /* ---------- notificări ---------- */

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    if (!this.isOnline) this.autoPayRent();   // chiria omului se plătește singură; fereastra apare doar când lipsesc bani
    this.version++;
    for (const fn of [...this.listeners]) fn(this);
  }

  /* ---------- mod online ---------- */

  get isOnline() {
    return this.myPlayerId !== null;
  }

  /** Oaspete: nu rulează motorul, doar trimite intenții și afișează starea primită. */
  get isGuest() {
    return this.intentSender !== null;
  }

  enterOnlineHost(myId) {
    this.myPlayerId = myId;
    this.lastSetup = null;   // revanșa e doar locală
    this.intentSender = null;
    this.emit();
  }

  enterOnlineGuest(myId, sender) {
    this.myPlayerId = myId;
    this.lastSetup = null;
    this.intentSender = sender;
    this.emit();
  }

  leaveOnline() {
    this.myPlayerId = null;
    this.intentSender = null;
    this.emit();
  }

  /** Pe oaspete: trimite intenția și returnează true. Pe gazdă/local: false. */
  guestSend(build) {
    if (!this.intentSender) return false;
    if (this.myPlayerId === null) return true;
    this.intentSender(build(this.myPlayerId));
    return true;
  }

  tileOf(propertyId) {
    return this.catalog.board.findIndex((t) => t.type === TILE.PROPERTY && t.propertyId === propertyId);
  }

  /* ---------- citiri ---------- */

  get currentPlayer() {
    return this.game?.players[this.currentIndex] ?? null;
  }

  get pendingOffer() {
    return this.offer;
  }

  get isOver() {
    return this.winnerName !== null;
  }

  get expansionBoard() {
    return this.boardLayout === 'marea' || this.boardLayout === 'national';
  }

  get manualBankDraw() {
    return this.boardLayout === 'national' && this.pendingDraw === 'LOTO' && !this.currentPlayer?.isBot;
  }

  get autoDrawReady() {
    return this.expansionBoard && !this.manualBankDraw && !this.isGuest && !this.winnerName &&
      this.activeDialog?.type === 'DRAW';
  }

  selectBoard(layout, marketEnabled = true) {
    const expansion = ['national', 'marea'].includes(layout) ? this.catalog[layout] : null;
    const { board, actions, telex = this.classic.telex } = expansion ?? this.classic;
    this.boardLayout = expansion ? layout : 'new';
    const useMarket = layout === 'national' && marketEnabled;
    if (this.catalog.board === board && !!this.useMarket === useMarket) return;
    this.useMarket = useMarket;
    Object.assign(this.catalog, { board, actions, telex: useMarket ? [...telex, ...marketCards] : telex });
    this.engine = new TurnEngine(this.catalog, this.rng);
  }

  /** Dialogul activ, sau null dacă tura poate continua. */
  get activeDialog() {
    const g = this.game;
    if (!g) return null;
    const actions = this.catalog.actions;
    if (this.orderDraw) return { type: 'ORDER' };
    if (g.houseTax) {
      const h = g.houseTax;
      return h.percent ? { type: 'HOUSE_RESULT', ...h }
        : { type: 'HOUSE_CHOICE', value: estateValue(this.currentPlayer, actions), ...h };
    }
    if (this.debt) {
      if (!this.isOnline && !debtEquals(this.debtAcknowledged, this.debt)) {
        const name = g.players.find((p) => p.id === this.debt.debtorId)?.name;
        if (!name) return null;
        return { type: 'LIQUIDATION_HANDOVER', debtorName: name };
      }
      return { type: 'DEBT', debt: this.debt };
    }
    if (this.offer) {
      return { type: 'BUY', offer: this.offer, property: actions[this.offer.propertyId] };
    }
    if (this.feeOffer) {
      const property = actions[this.feeOffer.propertyId];
      return { type: 'BANK_FEE', offer: this.feeOffer, property, taxAmount: property.titleTax };
    }
    if (this.rentDue) {
      const owner = g.players.find((p) => p.id === this.rentDue.ownerId);
      if (!owner) return null;
      return { type: 'RENT', due: this.rentDue, property: actions[this.rentDue.propertyId], owner, rentAmount: this.rentDue.amount };
    }
    if (this.shownCard) return { type: 'CARD', card: this.shownCard };
    if (g.foreclosure) return { type: 'FORECLOSURE', ...g.foreclosure };
    if (this.pendingDraw) return { type: 'DRAW', kind: this.pendingDraw };
    if (this.handoverTo) {
      const name = g.players.find((p) => p.id === this.handoverTo)?.name;
      if (!name) return null;
      return { type: 'HANDOVER', playerName: name };
    }
    return null;
  }

  /** Id-ul proprietății de pe căsuța pe care stă jucătorul, sau null. */
  landedPropertyId(playerId) {
    const p = this.game?.players.find((x) => x.id === playerId);
    if (!p) return null;
    const tile = this.catalog.board[p.position];
    return tile && tile.type === TILE.PROPERTY ? tile.propertyId : null;
  }

  propertyAtTile(index) {
    const tile = this.catalog.board[index];
    return tile && tile.type === TILE.PROPERTY ? tile.propertyId : null;
  }

  anaf(targetId = null) {
    if (this.boardLayout !== 'national' || this.winnerName || this.activeDialog || !this.currentPlayer) return false;
    const serial = this.game.fiscalNotice?.serial ?? 0;
    if (this.guestSend(id => ({t:EV.ANAF, playerId:id, targetId, serial}))) return true;
    const result = assessLuxury(this.game, this.currentPlayer.id, targetId);
    if (!result) return false;
    this.game = result.state;
    this.debt = result.debt;
    this.emit();
    return true;
  }

  bankClient() {
    if (this.boardLayout !== 'national' || this.winnerName || !this.game) return null;
    const dialog = this.activeDialog;
    if (dialog?.type === 'DEBT') return this.game.players.find(p => p.id === this.debt.debtorId);
    return dialog ? null : this.currentPlayer;
  }

  loanQuote(amount) {
    const player = this.bankClient();
    return player && evaluateLoanRequest(this.game, player, amount, this.catalog.actions);
  }

  borrow(amount) {
    const p = this.bankClient();
    if (!p || this.loanQuote(amount).status !== 'approved') return false;
    if (this.guestSend(id => ({ t: EV.LOAN, playerId: id, amount }))) return true;
    this.game = issueLoan(this.game, p, amount, this.catalog.actions, this.rng);
    if (this.debt && p.money + amount >= this.debt.amount) this.settleDebt([]);
    else this.emit();
    return true;
  }

  prepay(requested, expectedDebt) {
    const p = this.bankClient();
    if (!p?.stateBailoutDebt || (expectedDebt !== undefined && expectedDebt !== p.stateBailoutDebt)) return false;
    const payment = requested === undefined ? p.stateBailoutDebt : requested;
    if (!Number.isSafeInteger(payment) || payment <= 0 || payment > Math.min(p.money, p.stateBailoutDebt)) return false;
    if (this.guestSend(id => ({ t: EV.PREPAY, playerId: id, amount: payment, expectedDebt: p.stateBailoutDebt }))) return true;
    const next = { ...p };
    const amount = reduceLoan(next, payment);
    next.money -= amount;
    this.game = { ...this.game, players: this.game.players.map(q => q.id === p.id ? next : q),
      bankMoney: this.game.bankMoney + amount, history: [...this.game.history, `${p.name} a rambursat anticipat ${amount} ECU. ${next.stateBailoutDebt ? `Rest de plată: ${next.stateBailoutDebt} ECU.` : 'Gajul a fost ridicat.'}`] };
    this.emit();
    return true;
  }

  decideForeclosure(accept) {
    if (this.activeDialog?.type !== 'FORECLOSURE') return false;
    const offer = this.game.foreclosure;
    if (accept && this.currentPlayer.money < offer.price) return false;
    if (this.guestSend(id => ({ t: EV.FORECLOSE, playerId: id, accept, propertyId: offer.propertyId }))) return true;
    const next = accept ? foreclose(this.game, offer) : { ...this.game, foreclosure: null };
    if (!next) return false;
    this.game = next;
    this.emit();
    return true;
  }

  /** Acțiunile vândabile ale unui jucător: anexa de sus și întreaga acțiune. */
  sellableFor(playerId) {
    const p = this.game?.players.find((x) => x.id === playerId);
    if (!p) return [];
    const out = [];
    for (const [propId, level] of Object.entries(p.ownedProperties)) {
      if (level > 0) out.push({ propertyId: propId, annexIndex: level }, { propertyId: propId, annexIndex: null });
      else out.push({ propertyId: propId, annexIndex: null });
    }
    return out;
  }

  /** Snapshot pentru salvare locală sau publicare online (gazda). Null înainte de start. */
  snapshot() {
    const g = this.game;
    if (!g) return null;
    const offerSnap = (o) => (o ? { playerId: o.playerId, propertyId: o.propertyId, annexIndex: o.option.type === 'ANNEX' ? o.option.annex.index : null } : null);
    return {
      state: { ...g, stats: g.stats ?? {} },
      currentIndex: this.currentIndex,
      ...(this.orderDraw && { orderDraw: this.orderDraw }),
      diceCount: this.diceCount,
      easyMode: this.easyMode,
      rerolled: this.rerolled,
      boardLayout: this.boardLayout,
      rapidMode: this.rapidMode,
      lastDice: this.lastDice,
      winnerName: this.winnerName,
      turnAwaitingEnd: this.turnAwaitingEnd,
      skipBanner: this.skipBanner,
      offer: offerSnap(this.offer),
      feeOffer: offerSnap(this.feeOffer),
      rentDue: this.rentDue,
      debt: this.debt,
      card: this.shownCard,
      pendingMove: this.pendingMove,
      pendingDraw: this.pendingDraw,
      decks: { loto: this.engine.lotoDeck.snapshot(), telex: this.engine.telexDeck.snapshot() },
    };
  }

  /** Oaspete: înlocuiește starea locală cu cea oficială de la gazdă. */
  applySnapshot(s) {
    this.selectBoard(s.boardLayout, !!s.state.market);
    const actions = this.catalog.actions;
    const toOffer = (o) => {
      if (!o) return null;
      const prop = actions[o.propertyId];
      if (!prop) return null;
      const player = s.state.players.find(p => p.id === o.playerId);
      if (o.annexIndex != null && !prop.annexes.some(a => a.index === o.annexIndex)) return null;
      const price = purchasePrice(s.state, player, prop, o.annexIndex ?? 0);
      const option =
        o.annexIndex == null
          ? { type: 'TITLE', price }
          : { type: 'ANNEX', annex: { ...prop.annexes.find((a) => a.index === o.annexIndex), price } };
      return { playerId: o.playerId, propertyId: o.propertyId, option };
    };
    this.game = s.state;
    if (s.boardLayout === 'national' && s.state.jackpotTarget == null) {
      this.game = { ...s.state, ...newJackpot(this.rng) };
    }
    this.lastRent = this.game.rentReceipt ?? null;
    if (s.boardLayout === 'national') {
      if (this.game.nextDecreeStartTarget == null) this.game = { ...this.game, activeEmergencyDecree:null, nextDecreeStartTarget:targetAfter(0,this.rng) };
      const players = s.state.players.map(player => {
        const obsolete = Object.entries(player.ownedProperties).filter(([id, level]) =>
          actions[id] && level > actions[id].annexes.length);
        player = { ...player, ...loanFields(player), ...fiscalPlayer(player,s.state.stats?.[player.id]?.collected) };
        if (!obsolete.length) return player;
        const ownedProperties = { ...player.ownedProperties };
        const paidPrices = { ...player.paidPrices };
        for (const [id] of obsolete) {
          ownedProperties[id] = actions[id].annexes.length;
          if (paidPrices[id]) paidPrices[id] = Object.fromEntries(
            Object.entries(paidPrices[id]).filter(([level]) => Number(level) <= ownedProperties[id]));
        }
        return { ...player, ownedProperties, ...(player.paidPrices && { paidPrices }) };
      });
      this.game = { ...this.game, players };
    }
    this.orderDraw = s.orderDraw ?? null;
    // Doar restore() reia cronometrul local. O cameră online nu îl moștenește.
    this.orderTimeMs = null;
    this.deadlineMs = null;
    this.currentIndex = this.orderDraw ? drawIndex(this.orderDraw) : s.currentIndex;
    this.diceCount = s.diceCount === 2 ? 2 : 1;   // salvările vechi au un singur zar
    this.easyMode = !!s.easyMode;                 // salvările vechi nu au mod ușor
    this.rerolled = !!s.rerolled;
    this.rapidMode = !!s.rapidMode;
    if (!sameDice(s.lastDice, this.lastDice)) this.rollNonce++;
    this.lastDice = s.lastDice;
    this.winnerName = s.winnerName;
    this.abandonedBy = null;
    this.turnAwaitingEnd = s.turnAwaitingEnd;
    this.skipBanner = s.skipBanner;
    this.offer = toOffer(s.offer);
    this.feeOffer = toOffer(s.feeOffer);
    this.rentDue = s.rentDue;
    this.debt = s.debt;
    this.pendingDraw = s.pendingDraw;
    this.shownCard = s.card;
    this.pendingMove = s.pendingMove ?? null;
    this.engine.lotoDeck.restore(s.decks?.loto, this.catalog.loto);
    this.engine.telexDeck.restore(s.decks?.telex, this.catalog.telex);
    this.handoverTo = null;
    this.debtAcknowledged = null;
    this.emit();
  }

  /* ---------- timp, pornire, restaurare ---------- */

  timeUp() {
    const g = this.game;
    if (!g || this.orderDraw || this.winnerName !== null) return;
    const ranked = rankPlayers(g.players, this.catalog.actions);
    this.finalRanking = ranked.map((p) => `${p.name}: ${netWorth(p, this.catalog.actions)} ECU`);
    this.winnerName = ranked[0].name;
    this.deadlineMs = null;
    this.emit();
  }

  /** Reia o partidă salvată. leftMs = timpul rămas, null = fără limită. */
  restore(s, leftMs) {
    this.lastSetup = null;   // setările inițiale ale unei partide reluate nu sunt salvate
    this.applySnapshot(s);
    this.orderTimeMs = this.orderDraw ? leftMs : null;
    this.deadlineMs = this.orderDraw || leftMs == null ? null : Date.now() + leftMs;
  }

  timeLeftMs() {
    if (this.orderDraw) return this.orderTimeMs;
    return this.deadlineMs == null ? null : Math.max(0, this.deadlineMs - Date.now());
  }

  /**
   * @param {{id?: string, name: string, colorKey: string, piece?: string, isBot?: boolean}[]} setup
   * @param {number|null} moneyPerPlayer  null = împărțire egală a tirajului
   * @param {number|null} timeLimitMinutes
   * @param {{drawOrder?: boolean}} [options] Trage la sorți înainte de prima tură.
   */
  startGame(setup, moneyPerPlayer = null, timeLimitMinutes = null, diceCount = 1, boardLayout = 'new', rapidMode = false, marketEnabled = true, { drawOrder = false } = {}) {
    if (diceCount !== 1 && diceCount !== 2) throw new Error('Un zar sau două');
    boardLayout = boardLayoutFor(boardLayout);
    // pentru „Revanșă”: aceiași jucători, culori și opțiuni
    this.lastSetup = { setup: setup.map((s) => ({ ...s })), moneyPerPlayer, timeLimitMinutes, diceCount, boardLayout, rapidMode, marketEnabled };
    this.diceCount = diceCount;
    this.rapidMode = !!rapidMode;
    this.selectBoard(boardLayout, marketEnabled);
    const duration = timeLimitMinutes ? timeLimitMinutes * 60_000 : null;
    this.orderDraw = drawOrder ? newDraw(setup.length) : null;
    this.orderTimeMs = drawOrder ? duration : null;
    this.deadlineMs = !drawOrder && duration ? Date.now() + duration : null;
    this.finalRanking = [];
    if (!(setup.length >= 2 && setup.length <= 4)) throw new Error('Între 2 și 4 jucători');
    if (new Set(setup.map((s) => s.colorKey)).size !== setup.length) throw new Error('Culori duplicate');
    if (!setup.some((s) => !s.isBot)) throw new Error('Cel puțin un jucător trebuie să fie om');
    const dist = moneyPerPlayer == null ? distributeStartingMoney(setup.length) : distributeStartingMoney(setup.length, moneyPerPlayer);
    const players = setup.map((s, i) => ({
      id: s.id ?? `p${i}`,
      name: s.name,
      color: s.colorKey,
      ...pieceFields(s.piece),
      money: dist.playerMoney,
      position: GameRules.START_POSITION,
      ownedProperties: {},
      skipTurns: 0,
      houseSince: -1,
      ...(this.boardLayout === 'national' && { ...loanFields(), ...fiscalPlayer() }),
      ...(this.useMarket && { rataInflatieJucator: 0 }),
      isBot: !!s.isBot,
      catalin: !!s.isBot && !!s.catalin,   // CatalinRobot: robot cu zarul în favoarea lui
      easy: !!s.isBot && !!s.easy,         // robot ușor: zar fără noroc
    }));
    this.lastRent = null;
    this.game = { ...(this.boardLayout === 'national' && { ...newJackpot(this.rng), nextDecreeStartTarget:targetAfter(0,this.rng), activeEmergencyDecree:null }), ...(this.useMarket && { market: newMarket() }), turn: 1, players, bankMoney: dist.bankMoney, history: [], stats: {} };
    this.easyMode = players.some((p) => p.easy);
    this.rerolled = false;
    this.currentIndex = 0;
    this.offer = null;
    this.feeOffer = null;
    this.rentDue = null;
    this.debt = null;
    this.shownCard = null;
    this.pendingMove = null;
    this.pendingDraw = null;
    this.turnAwaitingEnd = false;
    this.winnerName = null;
    this.abandonedBy = null;
    this.lastDice = [];
    this.skipBanner = null;
    this.handoverTo = null;
    this.debtAcknowledged = null;
    this.beginTurnIfSkipping();
    this.emit();
  }

  /** Un singur zar uniform, inclusiv pentru roboți și în modul cu două zaruri.
   * Oaspetele cere aruncarea. Numai gazda generează și publică rezultatul. */
  rollForOrder(value) {
    if (!this.orderDraw || this.isOver) return false;
    const { pending, serial } = drawStatus(this.orderDraw);
    if (!pending || pending.next !== this.currentIndex) return false;
    if (this.isGuest) {
      if (this.currentPlayer.id !== this.myPlayerId) return false;
      return this.guestSend(id => ({ t: EV.ORDER, playerId: id, serial }));
    }
    const draw = recordRoll(this.orderDraw, this.currentIndex, value ?? rollDie(this.rng));
    if (!draw) return false;
    this.orderDraw = draw;
    this.currentIndex = drawIndex(draw);
    this.emit();
    return true;
  }

  finishOrder() {
    if (!this.orderDraw || this.isGuest || this.isOver) return false;
    const { order, pending } = drawStatus(this.orderDraw);
    if (pending) return false;
    const players = order.map(i => this.game.players[i]);
    const results = order.map(i => `${this.game.players[i].name} (${this.orderDraw.scores[i].join(' → ')})`);
    this.game = { ...this.game, players, history: [...this.game.history, `Ordinea de joc: ${results.join(' · ')}.`] };
    this.currentIndex = 0;
    this.orderDraw = null;
    this.deadlineMs = this.orderTimeMs == null ? null : Date.now() + this.orderTimeMs;
    this.orderTimeMs = null;
    this.emit();
    return true;
  }

  /* ---------- confirmări ---------- */

  acknowledgeLiquidation() {
    this.debtAcknowledged = this.debt;
    this.emit();
  }

  acknowledgeHandover() {
    if (this.handoverTo === null) return;
    this.handoverTo = null;
    this.emit();
  }

  /** Predarea telefonului: doar între cel puțin doi oameni pe același dispozitiv, și nu către un robot. */
  prepareHandover() {
    if (this.isOnline) return;
    const players = this.game?.players ?? [];
    const next = players[this.currentIndex];
    const humans = players.filter((p) => !p.isBot).length;
    this.handoverTo = humans >= 2 && next && !next.isBot ? next.id : null;
  }

  /** Jucătorul la rând stă la Casa de Odihnă: îi scade o tură fără zar. */
  beginTurnIfSkipping() {
    const g = this.game;
    if (!g) return;
    const p = g.players[this.currentIndex];
    if (!p) return;
    if (!(p.skipTurns > 0)) {
      if (this.engine.isWaitingAtHouse(g, this.currentIndex)) {
        this.skipBanner = `${p.name} așteaptă la Casa de Odihnă: iese primul cel care a ajuns înaintea lui`;
        this.turnAwaitingEnd = true;
      }
      return;
    }
    const result = this.engine.skipTurn(g, this.currentIndex);
    this.game = result.state;
    const house = g.players[this.currentIndex].position >= 0 && this.catalog.board[p.position]?.type === TILE.CASA;
    const duration = this.boardLayout === 'national' ? 3 : GameRules.CASA_ODIHNA_SKIP_TURNS;
    this.skipBanner = house
      ? `${p.name} se odihnește: tura ${duration - p.skipTurns + 1} din ${duration}.`
      : `${p.name} stă pe loc. Ture rămase de sărit: ${p.skipTurns - 1}.`;
    this.turnAwaitingEnd = true;
  }

  /* ---------- acțiuni ale jucătorului ---------- */

  /** Aruncă zarul și mută pionul. Blocat cât timp există un dialog activ. */
  roll(die) {
    if (this.orderDraw) return;
    // un zar (număr) sau două (listă); valoarea e totalul, ca în aplicația Android, iar zarurile vin în plus
    const dice = Array.isArray(die) ? die : [die];
    if (this.guestSend((id) => ({ t: EV.ROLL, playerId: id, value: dice.reduce((a, b) => a + b, 0), dice: dice.length === 2 ? dice : null }))) return;
    const g = this.game;
    if (!g) return;
    if (this.activeDialog || this.turnAwaitingEnd || this.winnerName !== null) return;
    const r = this.engine.playTurn(g, this.currentIndex, dice);
    this.game = r.state;
    this.lastDice = dice;
    this.rollNonce++;
    this.offer = r.offer;
    this.rentDue = r.rentDue;
    this.debt = r.debt;
    this.debtAcknowledged = null;
    this.shownCard = r.card;
    this.pendingMove = r.pendingMove;
    this.pendingDraw = r.pendingDraw;
    this.turnAwaitingEnd = true;
    this.checkWinner();
    this.emit();
  }

  acceptOffer() {
    const o = this.offer;
    if (!o) return;
    if (this.guestSend((id) => ({ t: EV.BUY, playerId: id, tile: this.tileOf(o.propertyId) }))) return;
    if (!this.game) return;
    this.game = this.engine.applyBuy(this.game, o);
    this.offer = null;
    this.turnAwaitingEnd = true;
    this.checkWinner();
    this.emit();
  }

  priceFor(prop, level, player = this.currentPlayer) {
    return purchasePrice(this.game, player, prop, level);
  }

  marketPrices() {
    if (!this.game?.market || !this.currentPlayer?.rataInflatieJucator) return null;
    return this.catalog.board.map(tile => {
      const prop = this.catalog.actions[tile.propertyId];
      if (!prop || this.engine.ownerOf(this.game, prop.id)) return null;
      return this.priceFor(prop, 0);
    });
  }

  remainingAnnexes() {
    const o = this.offer;
    if (active(this.game ?? {},'construction_freeze') || !this.rapidMode || o?.option.type !== 'ANNEX' || !this.game) return [];
    const player = this.game.players.find((p) => p.id === o.playerId);
    const property = this.catalog.actions[o.propertyId];
    if (!player || !property || player.ownedProperties[o.propertyId] == null) return [];
    const level = player.ownedProperties[o.propertyId];
    if (o.option.annex.index !== level + 1) return [];
    return property.annexes.filter((a) => a.index > level).sort((a, b) => a.index - b.index)
      .map(a => ({ ...a, price: this.priceFor(property, a.index, player) }));
  }

  buyAnnexes(count) {
    const remaining = this.remainingAnnexes();
    if (!Number.isInteger(count) || count < 1 || count > remaining.length) return false;
    const annexes = remaining.slice(0, count);
    const offer = this.offer;
    if (this.isGuest && this.boardLayout === 'national') {
      this.guestSend(id => ({ t: EV.BUY, playerId: id, tile: this.tileOf(offer.propertyId), count }));
      return true;
    }
    if (this.isGuest) {   // oaspetele trimite câte o anexă; gazda o cumpără și publică rezultatul
      for (let i = 0; i < count; i++) this.guestSend((id) => ({ t: EV.ANNEX, playerId: id, tile: this.tileOf(offer.propertyId) }));
      return true;
    }
    const buyer = this.game.players.find((p) => p.id === offer.playerId);
    const total = annexes.reduce((sum, a) => sum + a.price, 0);
    if (buyer.money < total) return false;
    if (this.expansionBoard && buyer.isBot &&
        buyer.money - total < this.annexReserve(this.game.players.indexOf(buyer))) return false;
    let state = this.game;
    for (const annex of annexes) {
      state = this.engine.applyBuy(state, { playerId: offer.playerId, propertyId: offer.propertyId, option: { type: 'ANNEX', annex } });
    }
    this.game = state;
    this.offer = null;
    this.turnAwaitingEnd = true;
    this.checkWinner();
    this.emit();
    return true;
  }

  annexReserve(playerIndex) {
    return safetyBuffer(this.game, playerIndex, this.catalog.board, this.catalog.actions, this.diceCount);
  }

  buyAllAnnexes() {
    return this.buyAnnexes(this.remainingAnnexes().length);
  }

  /** NU la titlu deschide balonul cu taxa; NU la anexă nu are taxă. */
  refuseOffer() {
    const o = this.offer;
    if (!o) return;
    if (this.guestSend((id) => ({ t: EV.DECLINE, playerId: id, tile: this.tileOf(o.propertyId) }))) return;
    this.offer = null;
    if (o.option.type === 'TITLE') this.feeOffer = o;
    else this.turnAwaitingEnd = true;
    this.emit();
  }

  chooseHouse(bypass) {
    if (this.activeDialog?.type !== 'HOUSE_CHOICE') return false;
    if (this.guestSend(id => ({ t: bypass ? EV.BYPASS : EV.REST, playerId: id }))) return true;
    const g = this.game;
    const player = this.currentPlayer;
    const percent = bypass ? 1 + Math.floor(this.rng() * 6) : 1;
    const amount = estateTax(estateValue(player, this.catalog.actions), percent);
    const paid = player.money >= amount;
    const reason = `impozit pe patrimoniu (${percent}%)`;
    const decision = bypass ? `a dat ${percent} la zarul de bypass` : 'a ales 3 ture la Casa de Odihnă';
    const text = `${player.name} ${decision} și ${paid ? 'a achitat' : 'datorează'} ${amount} ECU către stat pentru ${reason}.`;
    const next = { ...player, skipTurns: bypass ? 0 : 3,
      houseSince: bypass ? -1 : Math.max(0, ...g.players.map(p => p.houseSince)) + 1,
      money: player.money - (paid ? amount : 0) };
    this.game = { ...g, players: g.players.map(p => p === player ? next : p),
      bankMoney: g.bankMoney + (paid ? amount : 0), history: [...g.history, text],
      houseTax: bypass ? { playerId: player.id, percent, amount, paid } : null,
      ...(bypass && { bypassNotice: { serial: (g.bypassNotice?.serial ?? 0) + 1, text } }) };
    if (!paid) {
      this.debt = { debtorId: player.id, creditorId: null, amount, reason };
      this.debtAcknowledged = null;
    }
    this.turnAwaitingEnd = true;
    this.emit();
    return true;
  }

  acknowledgeHouse() {
    if (this.activeDialog?.type !== 'HOUSE_RESULT') return false;
    if (this.guestSend(id => ({ t: EV.HOUSE_OK, playerId: id }))) return true;
    this.game = { ...this.game, houseTax: null };
    this.emit();
    return true;
  }

  botShouldBypass() {
    const g = this.game;
    const actions = this.catalog.actions;
    const built = g.players.reduce((sum, p) => sum + Object.values(p.ownedProperties)
      .reduce((subtotal, level) => subtotal + 1 + level, 0), 0);
    const capacity = Object.values(actions).reduce((sum, prop) => sum + 1 + prop.annexes.length, 0);
    const worstTax = estateTax(estateValue(this.currentPlayer, actions), 6);
    return built < capacity * 2 / 3 && this.currentPlayer.money - worstTax >= this.annexReserve(this.currentIndex);
  }

  acknowledgeBankFee() {
    if (this.guestSend((id) => ({ t: EV.ACK, playerId: id }))) return;
    const o = this.feeOffer;
    if (!o || !this.game) return;
    const r = this.engine.declineOffer(this.game, o);
    this.game = r.state;
    this.feeOffer = null;
    this.debt = r.debt;
    this.debtAcknowledged = null;
    this.turnAwaitingEnd = true;
    this.checkWinner();
    this.emit();
  }

  /** Chiria de plătit de un om (nu de robot) se plătește fără fereastră. Fără bani, motorul face datorie și apare lichidarea. */
  autoPayRent() {
    const r = this.rentDue;
    const payer = this.game?.players.find((p) => p.id === r?.payerId);
    if (r && payer && !payer.isBot) this.payRent();
  }

  payRent() {
    if (this.guestSend((id) => ({ t: EV.RENT, playerId: id }))) return;
    const r = this.rentDue;
    if (!r || !this.game) return;
    const res = this.engine.payRent(this.game, r);
    this.game = res.state;
    if (!res.debt) this.lastRent = res.state.rentReceipt;
    this.rentDue = null;
    this.debt = res.debt;
    this.debtAcknowledged = null;
    this.turnAwaitingEnd = true;
    this.checkWinner();
    this.emit();
  }

  /** Trage cartonașul din pachetul pe care a ajuns jucătorul. */
  drawCard() {
    if (this.guestSend((id) => ({ t: EV.DRAW, playerId: id }))) return;
    const kind = this.pendingDraw;
    if (!kind || !this.game || this.activeDialog?.type !== 'DRAW' || this.winnerName) return;
    const r = this.engine.drawCard(this.game, this.currentIndex, kind);
    this.game = r.state;
    this.pendingDraw = null;
    this.shownCard = r.card;
    this.pendingMove = r.pendingMove;
    this.debt = r.debt;
    this.turnAwaitingEnd = true;
    this.checkWinner();
    this.emit();
  }

  /** Confirmarea cartonașului. Dacă cere o mutare, o aplică acum. */
  dismissCard() {
    if (this.guestSend((id) => ({ t: EV.ACK, playerId: id }))) return;
    if (!this.shownCard) return;
    if (this.boardLayout === 'national' && this.shownCard.kind === 'LOTO' && this.catalog.board[this.currentPlayer.position]?.type === TILE.BANK) {
      const foreclosure = foreclosureOffer(this.game, this.currentPlayer.id, this.catalog.actions);
      if (foreclosure) this.game = { ...this.game, foreclosure };
    }
    this.shownCard = null;
    const steps = this.pendingMove;
    this.pendingMove = null;
    if (steps != null && this.game) {
      const r = this.engine.moveBy(this.game, this.currentIndex, steps);
      this.game = r.state;
      this.offer = r.offer;
      this.rentDue = r.rentDue;
      this.debt = r.debt;
      this.shownCard = r.card;
      this.pendingMove = r.pendingMove;
      this.pendingDraw = r.pendingDraw;
    }
    this.turnAwaitingEnd = true;
    this.checkWinner();
    this.emit();
  }

  /** Cumpără următoarea anexă a unei proprietăți deținute. Nu încheie tura. */
  buyNextAnnex(propertyId) {
    if (this.guestSend((id) => ({ t: EV.ANNEX, playerId: id, tile: this.tileOf(propertyId) }))) return;
    const g = this.game;
    if (!g) return;
    const owner = this.engine.ownerOf(g, propertyId);
    if (!owner) return;
    const level = owner.ownedProperties[propertyId];
    const prop = this.catalog.actions[propertyId];
    const annex = nextAnnex(prop, level);
    if (active(g,'construction_freeze') || !annex || owner.id !== this.currentPlayer?.id || owner.money < this.priceFor(prop, annex.index, owner)) return;
    if (!this.turnAwaitingEnd || this.activeDialog) return;
    this.game = this.engine.applyBuy(g, { playerId: owner.id, propertyId, option: { type: 'ANNEX', annex } });
    this.emit();
  }

  /** Vânzările alese pentru datorie. Dacă datoria e stinsă, tura se poate încheia. */
  settleDebt(sales) {
    if (this.isGuest) {
      if (sales.length === 0) this.guestSend((id) => ({ t: EV.BANKRUPT, playerId: id }));
      else for (const s of sales) this.guestSend((id) => ({ t: EV.SELL, playerId: id, propertyId: s.propertyId, annexIndex: s.annexIndex }));
      return;
    }
    const d = this.debt;
    const g = this.game;
    if (!d || !g) return;
    const res = this.engine.settleDebt(g, d, sales);
    this.game = res.state;
    if (res.state.rentReceipt) this.lastRent = res.state.rentReceipt;
    if (res.pending === null) {
      const [nextDebt = null, ...next] = d.next ?? [];
      this.debt = nextDebt ? { ...nextDebt, next } : null;
      this.debtAcknowledged = null;
      if (res.bankrupt) {
        this.game = finishFiscalTurn(this.game,d.debtorId,this.rng);
        const activeId = g.players[this.currentIndex]?.id;
        const players = this.game.players;
        if (d.debtorId === activeId) {
          if (players.length > 0) this.currentIndex %= players.length;
          this.turnAwaitingEnd = false;
          this.skipBanner = null;
          this.shownCard = null;
          this.pendingMove = null;
          this.pendingDraw = null;
          this.prepareHandover();
          this.beginTurnIfSkipping();
        } else {
          this.currentIndex = players.findIndex((p) => p.id === activeId);
        }
      } else if (d.reason !== fineReason) {
        this.turnAwaitingEnd = true;
      }
    } else {
      this.debt = res.pending;
    }
    this.checkWinner();
    this.emit();
  }

  /** Încheie tura și trece la jucătorul următor. */
  /** Rearuncarea zarului (omul din fereastra de după aruncare, sau robotul ușor). O dată pe tură. */
  useReroll() {
    this.rerolled = true;
  }

  /** Zarul robotului ușor: dacă iese mic și nu s-a rearuncat în tura asta, îl rearunca o dată. */
  easyBotRoll(p) {
    const roll = () => Array.from({ length: this.diceCount }, () => this.botDie(0));
    const first = roll();
    if (!p.easy || this.rerolled || !isLowRoll(first)) return first;
    this.useReroll();
    return roll();
  }

  endTurn() {
    if (this.guestSend((id) => ({ t: EV.END, playerId: id }))) return;
    if (this.activeDialog || !this.turnAwaitingEnd) return;
    const size = this.game?.players.length ?? 0;
    if (size === 0) return;
    // a încheiat tura: dacă și-a refăcut rezerva de 15% din averea totală, poate cumpăra din nou anexe
    const done = this.game.players[this.currentIndex];
    if (done?.annexRecovery && done.money >= ANNEX_KEEP * netWorth(done, this.catalog.actions)) {
      this.game = { ...this.game, players: this.game.players.map((p) => (p === done ? { ...p, annexRecovery: false } : p)) };
    }
    this.game = finishFiscalTurn(this.game,done.id,this.rng);
    this.currentIndex = (this.currentIndex + 1) % size;
    this.rerolled = false;   // rearuncarea e o dată pe tură, pentru fiecare jucător
    // un rând complet (s-a întors la primul jucător) = o tură pentru statistici și pentru robot
    if (this.currentIndex === 0) this.game = { ...this.game, turn: this.game.turn + 1 };
    this.turnAwaitingEnd = false;
    this.skipBanner = null;
    this.prepareHandover();
    this.beginTurnIfSkipping();
    this.emit();
  }

  /**
   * Un pas al robotului la rând: confirmă predarea, decide dialogurile și aruncă zarul sau
   * încheie tura. Returnează false dacă nu e rândul unui robot. Apelantul așteaptă între pași.
   * Excepție față de Android: dacă datornicul e robot (nu jucătorul la rând), el vinde pentru datorie.
   */
  botNextAction() {
    if (this.isGuest || this.winnerName !== null) return false;
    const d = this.activeDialog;
    const debtor = this.debtorBot(d);
    if (debtor) {
      if (d.type === 'LIQUIDATION_HANDOVER') this.acknowledgeLiquidation();
      else {
        const amount = botLoanAmount(d.debt.amount - debtor.money, this.loanQuote(10000)?.approvedMax ?? 0);
        if (!amount || !this.borrow(amount)) this.settleDebt(botLiquidationSales(debtor, d.debt.amount, this.catalog.actions, this.game, this.catalog.board, this.diceCount));
      }
      return true;
    }
    const p = this.currentPlayer;
    if (!p || !p.isBot) return false;
    switch (d?.type) {
      case 'ORDER': return this.rollForOrder();
      case 'HANDOVER': this.acknowledgeHandover(); break;
      case 'LIQUIDATION_HANDOVER': this.acknowledgeLiquidation(); break;
      case 'DEBT': return false;   // datornicul e om: lichidează el
      case 'BUY': {
        const opt = d.offer.option;
        // Același mod de cumpărare pentru toți roboții; CatalinRobot se deosebește doar la zar și la cartonașe.
        const accept = catalinDecideBuy({
          state: this.game, botIdx: this.game.players.indexOf(p), board: this.catalog.board,
          actions: this.catalog.actions, propertyId: d.offer.propertyId, option: opt, diceCount: this.diceCount,
        });
        const coversRent = !this.expansionBoard || opt.type !== 'ANNEX' ||
          p.money - opt.annex.price >= this.annexReserve(this.currentIndex);
        if (accept && coversRent) {
          if (!this.buyAllAnnexes()) this.acceptOffer();
        }
        else this.refuseOffer();
        break;
      }
      case 'FORECLOSURE': this.decideForeclosure(p.money - d.price >= this.annexReserve(this.currentIndex)); break;
      case 'HOUSE_CHOICE': this.chooseHouse(this.botShouldBypass()); break;
      case 'HOUSE_RESULT': this.acknowledgeHouse(); break;
      case 'BANK_FEE': this.acknowledgeBankFee(); break;
      case 'RENT': this.payRent(); break;
      case 'CARD': this.dismissCard(); break;
      case 'DRAW': this.drawCard(); break;
      default:
        if (this.turnAwaitingEnd) {
          if (this.boardLayout === 'national') {
            if (p.money < 10000 && !p.stateBailoutDebt && this.loanQuote(10000)?.status === 'approved') {
              this.borrow(10000);
            } else if (p.stateBailoutDebt) {
              // rambursează din surplus, ca să nu ajungă la executare silită cu bani în cont
              const amount = botPrepayAmount(p, this.annexReserve(this.currentIndex));
              if (amount) this.prepay(amount, p.stateBailoutDebt);
            }
            const action = botFiscalAction(this.game, this.currentPlayer, this.rng);
            if (action) this.anaf(action.targetId);
          }
          this.endTurn();
        } else this.roll(p.catalin
          ? catalinDice(this.game, this.game.players.indexOf(p), this.catalog.board, this.catalog.actions, this.diceCount, this.rng)
          : this.easyBotRoll(p));
    }
    return true;
  }

  /** Datornicul dialogului, dacă e robot (lichidează el, nu jucătorul la rând). */
  debtorBot(d) {
    if (!d || (d.type !== 'DEBT' && d.type !== 'LIQUIDATION_HANDOVER')) return null;
    const id = d.type === 'DEBT' ? d.debt.debtorId : this.debt?.debtorId;
    const debtor = this.game?.players.find((x) => x.id === id);
    return debtor?.isBot ? debtor : null;
  }

  /** True dacă un robot trebuie să acționeze acum (pentru orchestrator). */
  get hasBotAction() {
    if (this.isGuest || this.winnerName !== null) return false;
    if (this.orderDraw && !drawStatus(this.orderDraw).pending) return false;
    if (this.debtorBot(this.activeDialog)) return true;
    return !!this.currentPlayer?.isBot;
  }

  checkWinner() {
    const players = this.game?.players;
    if (players && players.length === 1) this.winnerName = players[0].name;
  }

  abandon(playerId) {
    const game = this.game;
    if (!game || this.isOnline || this.isOver || this.orderDraw) return false;
    const leaving = game.players.find((player) => player.id === playerId && !player.isBot);
    if (!leaving) return false;
    const players = game.players.filter((player) => player.id !== playerId);
    if (!players.length) return false;

    const current = this.currentPlayer;
    this.game = {
      ...game,
      players,
      ...(game.foreclosure && [game.foreclosure.buyerId, game.foreclosure.debtorId].includes(playerId) && { foreclosure: null }),
      ...(current?.id === playerId || game.houseTax?.playerId === playerId ? { houseTax: null } : {}),
      bankMoney: game.bankMoney + leaving.money,
      history: [...game.history, `${leaving.name} a abandonat partida.`],
    };
    this.game = finishFiscalTurn(this.game, playerId, this.rng);
    if (current?.id === playerId) {
      this.currentIndex %= players.length;
      this.offer = null;
      this.feeOffer = null;
      this.rentDue = null;
      this.shownCard = null;
      this.pendingMove = null;
      this.pendingDraw = null;
      this.turnAwaitingEnd = false;
      this.rerolled = false;
      this.skipBanner = null;
    } else {
      this.currentIndex = players.findIndex((player) => player.id === current?.id);
      if (this.rentDue?.ownerId === playerId) this.rentDue = null;
    }

    if (this.debt) {
      const [first, ...next] = [this.debt, ...(this.debt.next ?? [])]
        .filter((debt) => debt.debtorId !== playerId && debt.creditorId !== playerId);
      this.debt = first ? { ...first, next } : null;
      this.debtAcknowledged = null;
    }
    if (players.length === 1 || players.every((player) => player.isBot)) {
      this.abandonedBy = leaving.name;
      this.winnerName = rankPlayers(players, this.catalog.actions)[0].name;
      this.deadlineMs = null;
      this.debt = null;
      this.rentDue = null;
    } else if (current?.id === playerId) {
      this.prepareHandover();
      this.beginTurnIfSkipping();
    }
    this.emit();
    return true;
  }

  replaceOnlinePlayersWithBots(ids) {
    if (!this.game) return;
    const seats = new Set(ids);
    let changed = false;
    const players = this.game.players.map((player) => {
      if (player.isBot || !seats.has(player.id)) return player;
      changed = true;
      return { ...player, isBot: true };
    });
    if (!changed) return;
    this.game = { ...this.game, players };
    this.emit();
  }
}

/** Zarul din starea oficială, comparat după valoare (pentru a ști dacă s-a aruncat din nou). */
function sameDice(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

