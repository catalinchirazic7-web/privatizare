// Protocolul online, compatibil cu aplicația Android (rooms/{cod}/info, state, intents).
// Port din RoomModels.kt, RoomRules.kt, RoomCode.kt, IntentCodec.kt, SnapshotCodec.kt și MultiplayerBridge.kt.
// Cheile JSON sunt cele din Kotlin; nu le schimba fără să schimbi și aplicația.

import { decodeDraw } from '../core/turnOrder.js';
import { fiscalPlayer } from '../core/fiscal.js';
import { loanFields } from '../core/loans.js';
import { PAWN_BY_KEY, pieceFields, boardLayoutFor } from '../core/model.js';

export const RoomStage = Object.freeze({ LOBBY: 'LOBBY', PLAYING: 'PLAYING', FINISHED: 'FINISHED' });
export const RoomRole = Object.freeze({ HOST: 'HOST', GUEST: 'GUEST', BOT: 'BOT' });
export const MAX_PLAYERS = 4;
export const MIN_PLAYERS = 2;
const SEATS = ['p0', 'p1', 'p2', 'p3'];

// Modul ales de gazdă la crearea camerei. Marea are chei de cameră separate (MP-).
export const ROOM_MODES = Object.freeze({
  classic: { label: 'Joc clasic', layout: 'new', dice: 1, rapid: false },
  marea: { label: 'MAREA PRIVATIZARE', layout: 'marea', dice: 1, rapid: false },
  national: { label: 'PRIVATIZAREA NAȚIONALĂ', layout: 'national', dice: 1, rapid: false },
  nationalRapid: { label: 'Națională · Mod rapid', layout: 'national', dice: 1, rapid: true },
  nationalDice2: { label: 'Națională · Două zaruri', layout: 'national', dice: 2, rapid: false },
  rapid: { label: 'MOD RAPID', layout: 'new', dice: 1, rapid: true },
  dice2: { label: 'Joc cu 2 zaruri', layout: 'new', dice: 2, rapid: false },
});

export class RoomException extends Error {}

/* ---------- Cod de cameră ---------- */

// Fără I, O, 0, 1 — ca să nu se confunde.
const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 4;

export const RoomCode = {
  generate(rng = Math.random) {
    let s = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) s += ROOM_ALPHABET[Math.floor(rng() * ROOM_ALPHABET.length)];
    return s;
  },
  isValid(code) {
    return code.length === ROOM_CODE_LENGTH && [...code].every((c) => ROOM_ALPHABET.includes(c));
  },
};

/* ---------- Reguli pure ale camerei ---------- */

export const RoomRules = {
  freeSeat(players) {
    return SEATS.find((id) => !players.some((p) => p.id === id)) ?? null;
  },
  freeColor(players) {
    return Object.keys(PAWN_BY_KEY).find((k) => !players.some((p) => p.color === k)) ?? null;
  },
  /** Motivul pentru care nu poți intra, sau null. */
  joinError(info, color) {
    if (!info) return 'Camera nu există.';
    if (info.stage !== RoomStage.LOBBY) return 'Meciul a început deja.';
    if (info.players.length >= MAX_PLAYERS) return 'Masa este plină.';
    if (info.players.some((p) => p.color === color)) return 'Pionul este deja luat de alt jucător.';
    return null;
  },
  isFull(info) {
    return info.players.length >= MAX_PLAYERS;
  },
  canStart(info) {
    return info.players.length >= MIN_PLAYERS && info.players.some((p) => p.role !== RoomRole.BOT);
  },
  toMap(info) {
    const players = {};
    for (const p of info.players) players[p.id] = { name: p.name, color: p.color, ...pieceFields(p.piece), role: p.role, ...(p.uid && { uid: p.uid }) };
    return { stage: info.stage, hostId: info.hostId, players, mode: info.mode ?? 'classic' };
  },
  /** Citește info din valoarea returnată de baza de date. Null dacă lipsește sau e stricată. */
  fromMap(raw) {
    if (!raw || typeof raw !== 'object') return null;
    if (!Object.values(RoomStage).includes(raw.stage)) return null;
    if (typeof raw.hostId !== 'string') return null;
    const players = [];
    if (raw.players && typeof raw.players === 'object') {
      for (const [id, pm] of Object.entries(raw.players)) {
        if (!pm || typeof pm !== 'object') continue;
        if (typeof pm.name !== 'string' || !PAWN_BY_KEY[pm.color] || !Object.values(RoomRole).includes(pm.role)) continue;
        // uid: utilizatorul Firebase (anonim) care a ocupat locul; gazda verifică intențiile după el
        players.push({ id, name: pm.name, color: pm.color, ...pieceFields(pm.piece), role: pm.role, ...(typeof pm.uid === 'string' && { uid: pm.uid }) });
      }
    }
    players.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const mode = ROOM_MODES[raw.mode] ? raw.mode : 'classic';
    return { stage: raw.stage, hostId: raw.hostId, players, mode };
  },
};

/* ---------- Evenimente (intențiile oaspeților) ---------- */

/**
 * Forma unui eveniment: { t, playerId, ... }.
 * t: ROLL (value), BUY (tile), DECLINE (tile), ANNEX (tile), END, RENT, ACK,
 *    SELL (prop, ax), BANKRUPT, DRAW.
 */
export const EV = Object.freeze({
  ORDER: 'ORDER', ANAF: 'ANAF', LOAN: 'LOAN', PREPAY: 'PREPAY', FORECLOSE: 'FORECLOSE', REST: 'REST', BYPASS: 'BYPASS', HOUSE_OK: 'HOUSE_OK', ROLL: 'ROLL', BUY: 'BUY', DECLINE: 'DECLINE', ANNEX: 'ANNEX', END: 'END', RENT: 'RENT',
  ACK: 'ACK', SELL: 'SELL', BANKRUPT: 'BANKRUPT', DRAW: 'DRAW',
});

const INTENT_KEY = { ORDER:'order', ANAF:'anaf', LOAN: 'loan', PREPAY: 'prepay', FORECLOSE: 'foreclose', REST: 'rest', BYPASS: 'bypass', HOUSE_OK: 'houseOk', ROLL: 'roll', BUY: 'buy', DECLINE: 'decline', ANNEX: 'annex', END: 'end', RENT: 'rent', ACK: 'ack', SELL: 'sell', BANKRUPT: 'bankrupt', DRAW: 'draw' };
const INTENT_TYPE = Object.fromEntries(Object.entries(INTENT_KEY).map(([k, v]) => [v, k]));

export const IntentCodec = {
  encode(e) {
    const o = { p: e.playerId, t: INTENT_KEY[e.t] };
    switch (e.t) {
      case EV.ORDER: o.serial = e.serial; break;
      case EV.ANAF: o.target = e.targetId; o.serial = e.serial; break;
      case EV.PREPAY: o.amount = e.amount; o.expectedDebt = e.expectedDebt; break;
      case EV.LOAN: o.amount = e.amount; break;
      case EV.FORECLOSE: o.accept = e.accept; o.prop = e.propertyId; break;
      case EV.ROLL: o.v = e.value; if (e.dice) o.d = e.dice; break;   // d: cele două zaruri, doar la jocul cu 2 zaruri
      case EV.BUY: o.tile = e.tile; if (e.count != null) o.count = e.count; break;
      case EV.DECLINE:
      case EV.ANNEX: o.tile = e.tile; break;
      case EV.SELL: o.prop = e.propertyId; o.ax = e.annexIndex ?? null; break;
      default: break;
    }
    return JSON.stringify(o);
  },
  /** null pentru o intenție necunoscută sau stricată. */
  decode(json) {
    try {
      const o = JSON.parse(json);
      const p = o.p;
      const t = INTENT_TYPE[o.t];
      if (typeof p !== 'string' || !t) return null;
      switch (t) {
        case EV.ORDER: return Number.isSafeInteger(o.serial) && o.serial >= 0 ? { t, playerId: p, serial: o.serial } : null;
        case EV.ANAF: return Number.isInteger(o.serial) && (o.target === null || typeof o.target === 'string') ? {t,playerId:p,targetId:o.target,serial:o.serial} : null;
        case EV.PREPAY:
          if (o.amount === undefined && o.expectedDebt === undefined) return { t, playerId:p };
          if (!Number.isSafeInteger(o.amount) || o.amount < 1 || !Number.isSafeInteger(o.expectedDebt) || o.expectedDebt < o.amount) return null;
          return { t, playerId:p, amount:o.amount, expectedDebt:o.expectedDebt };
        case EV.LOAN: return Number.isInteger(o.amount) && o.amount >= 10000 && o.amount <= 125000 && o.amount % 1000 === 0 ? { t, playerId: p, amount: o.amount } : null;
        case EV.FORECLOSE: return typeof o.accept === 'boolean' && typeof o.prop === 'string' ? { t, playerId: p, accept: o.accept, propertyId: o.prop } : null;
        case EV.ROLL: {
          // mesajele vechi (fără d) rămân valide, ca la aplicația Android
          const dice = Array.isArray(o.d) && o.d.length === 2 && o.d.every((d) => Number.isInteger(d) && d >= 1 && d <= 6) ? o.d : null;
          return { t, playerId: p, value: Number.isInteger(o.v) ? o.v : 1, ...(dice ? { dice } : {}) };
        }
        case EV.BUY:
        case EV.DECLINE:
        case EV.ANNEX:
          if (!Number.isInteger(o.tile)) return null;
          if (t === EV.BUY && o.count != null) {
            if (!Number.isInteger(o.count) || o.count < 1 || o.count > 4) return null;
            return { t, playerId: p, tile: o.tile, count: o.count };
          }
          return { t, playerId: p, tile: o.tile };
        case EV.SELL:
          if (typeof o.prop !== 'string' || (o.ax != null && !Number.isInteger(o.ax))) return null;
          return { t, playerId: p, propertyId: o.prop, annexIndex: o.ax ?? null };
        default: return { t, playerId: p };
      }
    } catch {
      return null;
    }
  },
};

/* ---------- Starea oficială (gazda -> oaspeți) ---------- */

// 1: fără „sv” (salvări locale și mesaje vechi). 2: sv și cheile intențiilor aplicate (ik).
// 3: ordinea se stabilește înainte de prima tură, inclusiv la predarea gazdei.
export const SNAPSHOT_VERSION = 3;

// În salvările vechi cunoaștem cel puțin titlurile încă deținute.
function titleHistory(titles, players) {
  const purchasedTitles = Array.isArray(titles) ? titles : players.flatMap(p => Object.keys(p.ownedProperties));
  return purchasedTitles.length ? { purchasedTitles } : {};
}

export const SnapshotCodec = {
  MAX_HISTORY: 20,

  encode(s) {
    const offer = (o) => (o ? { pl: o.playerId, pr: o.propertyId, ax: o.annexIndex ?? null } : null);
    const debt = (d) => ({ de: d.debtorId, am: d.amount, cr: d.creditorId ?? null, re: d.reason, ...(d.propertyId && { pr: d.propertyId }) });
    return JSON.stringify({
      sv: SNAPSHOT_VERSION,
      turn: s.state.turn,
      bank: s.state.bankMoney,
      ...(s.boardLayout === 'national' && {nextDecreeStartTarget:s.state.nextDecreeStartTarget,
        activeEmergencyDecree:s.state.activeEmergencyDecree, previousDecreeId:s.state.previousDecreeId, fiscalNotice:s.state.fiscalNotice}),
      ...(s.boardLayout === 'national' && s.state.foreclosure && { foreclosure: s.state.foreclosure }),
      ...(s.boardLayout === 'national' && { jackpotPool: s.state.jackpotPool, bankDrawsCount: s.state.bankDrawsCount,
        jackpotTarget: s.state.jackpotTarget }),
      ...(s.state.rentReceipt && { rentReceipt: s.state.rentReceipt }),
      ...(s.state.houseTax && { houseTax: s.state.houseTax }),
      ...(s.state.bypassNotice && { bypassNotice: s.state.bypassNotice }),
      ...(s.state.market && { market: s.state.market }),
      history: s.state.history.slice(-this.MAX_HISTORY),
      st: s.state.stats ?? {},
      ...titleHistory(s.state.purchasedTitles, s.state.players),
      ...(s.appliedIntents?.length && { ik: [...s.appliedIntents] }),
      players: s.state.players.map(encodePlayer),
      cur: s.currentIndex,
      ...(s.orderDraw && { orderDraw: s.orderDraw }),
      dice: s.lastDice,
      dc: s.diceCount ?? 1,
      rapid: !!s.rapidMode,
      bl: boardLayoutFor(s.boardLayout),
      easy: !!s.easyMode,
      rerolled: !!s.rerolled,
      winner: s.winnerName ?? null,
      await: s.turnAwaitingEnd,
      skip: s.skipBanner ?? null,
      offer: offer(s.offer),
      fee: offer(s.feeOffer),
      rent: s.rentDue ? { pa: s.rentDue.payerId, ow: s.rentDue.ownerId, pr: s.rentDue.propertyId, am: s.rentDue.amount } : null,
      debt: s.debt ? { ...debt(s.debt), ...(s.debt.next?.length ? { next: s.debt.next.map(debt) } : {}) } : null,
      move: s.pendingMove ?? null,
      ...(s.decks ? { decks: s.decks } : {}),
      draw: s.pendingDraw ?? null,
      card: s.card
        ? { k: s.card.kind, t: s.card.text, o: s.card.outcome, a: s.card.amount ?? null, d: s.card.destination ?? null, i: s.card.cardId ?? null }
        : null,
    });
  },

  /** Versiunea de schemă a unui snapshot codat (1 pentru cele vechi, fără „sv”). */
  versionOf(json) {
    const sv = JSON.parse(json).sv;
    return Number.isInteger(sv) && sv > 0 ? sv : 1;
  },

  decode(json) {
    const o = JSON.parse(json);
    const players = o.players.map(decodePlayer);
    const offer = (x) => (x ? { playerId: x.pl, propertyId: x.pr, annexIndex: x.ax ?? null } : null);
    const debt = (d) => ({ debtorId: d.de, amount: d.am, creditorId: d.cr ?? null, reason: d.re, ...(d.pr && { propertyId: d.pr }) });
    return {
      state: {
        turn: o.turn,
        players,
        ...titleHistory(o.purchasedTitles, players),
        bankMoney: o.bank,
        ...(o.bl === 'national' && o.nextDecreeStartTarget != null && {nextDecreeStartTarget:o.nextDecreeStartTarget,
          activeEmergencyDecree:o.activeEmergencyDecree ?? null, previousDecreeId:o.previousDecreeId, fiscalNotice:o.fiscalNotice}),
        ...(o.bl === 'national' && o.foreclosure && { foreclosure: o.foreclosure }),
        ...(o.bl === 'national' && o.jackpotTarget != null && { jackpotPool: o.jackpotPool, bankDrawsCount: o.bankDrawsCount,
          jackpotTarget: o.jackpotTarget }),
        ...(o.rentReceipt && { rentReceipt: o.rentReceipt }),
        ...(o.bl === 'national' && o.houseTax && { houseTax: o.houseTax }),
        ...(o.bl === 'national' && o.bypassNotice && { bypassNotice: o.bypassNotice }),
        ...(o.bl === 'national' && o.market && { market: o.market }),
        history: [...o.history],
        stats: Object.fromEntries(Object.entries(o.st ?? {}).map(([id, stats]) => [id, {
          visits: stats.visits ?? stats.v ?? {},
          collected: stats.collected ?? stats.c ?? 0,
        }])),
      },
      schemaVersion: Number.isInteger(o.sv) && o.sv > 0 ? o.sv : 1,
      appliedIntents: Array.isArray(o.ik) ? o.ik.filter((k) => typeof k === 'string') : [],
      currentIndex: o.cur,
      ...(o.orderDraw != null && { orderDraw: decodeDraw(o.orderDraw, o.players.length) }),
      lastDice: [...o.dice],
      diceCount: o.dc === 2 ? 2 : 1,
      rapidMode: !!o.rapid,
      boardLayout: boardLayoutFor(o.bl),
      easyMode: !!o.easy,
      rerolled: !!o.rerolled,
      winnerName: o.winner ?? null,
      turnAwaitingEnd: o.await === true,
      skipBanner: o.skip ?? null,
      offer: offer(o.offer),
      feeOffer: offer(o.fee),
      rentDue: o.rent ? { payerId: o.rent.pa, ownerId: o.rent.ow, propertyId: o.rent.pr, amount: o.rent.am } : null,
      debt: o.debt ? { ...debt(o.debt), ...(Array.isArray(o.debt.next) ? { next: o.debt.next.map(debt) } : {}) } : null,
      pendingMove: Number.isInteger(o.move) ? o.move : null,
      decks: o.decks,
      pendingDraw: o.draw || null,
      card: o.card
        ? {
            kind: o.card.k,
            text: o.card.t,
            outcome: o.card.o || 'NEUTRAL',
            amount: o.card.a ?? null,
            destination: o.card.d || null,
            cardId: o.card.i || null,
          }
        : null,
    };
  },
};

function encodePlayer(p) {
  return {
    ...(p.recentIncomes && { loan: loanFields(p), fiscal:fiscalPlayer(p) }),
    id: p.id, n: p.name, c: p.color, ...pieceFields(p.piece), m: p.money, pos: p.position, sk: p.skipTurns, bot: p.isBot,
    ...(p.rataInflatieJucator != null && { rate: p.rataInflatieJucator }),
    ...(p.recallPending && { rc: true }), ...(p.paidPrices && { paid: p.paidPrices }),
    cat: !!p.catalin, easy: !!p.easy, ar: !!p.annexRecovery, hs: p.houseSince, own: { ...p.ownedProperties },
  };
}

function decodePlayer(o) {
  return {
    ...(o.loan && loanFields(o.loan)),
    ...(o.fiscal && fiscalPlayer(o.fiscal)),
    id: o.id,
    name: o.n,
    color: o.c,
    ...pieceFields(o.piece),
    money: o.m,
    position: o.pos,
    skipTurns: o.sk,
    isBot: o.bot === true,
    catalin: o.cat === true,
    easy: o.easy === true,
    annexRecovery: o.ar === true,
    houseSince: o.hs ?? -1,
    ownedProperties: { ...o.own },
    ...(o.rate != null && { rataInflatieJucator: o.rate }),
    ...(o.rc && { recallPending: true }), ...(o.paid && { paidPrices: o.paid }),
  };
}
