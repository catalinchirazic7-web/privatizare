// Motorul turei. Nu avansează ordinea jucătorilor: apelantul o face.
// Port din TurnEngine.kt. Stările sunt tratate ca valori: fiecare pas produce un obiect nou.

import { active, chooseDecree, effectiveRent, fineReason, installmentRate, rentTaxRate } from './fiscal.js';
import { reduceLoan } from './loans.js';
import { changeRate, linksToPortfolio, purchasePrice, startAdjustment } from './market.js';
import { GameRules } from './rules.js';
import { TILE } from './model.js';
import { nextAnnex, componentSaleValue, wholeSaleValue } from './actions.js';
import { CardDeck, lotoResult, telexResult, lotoValue, telexValue } from './cards.js';
import { CATALIN_CONTROL } from './dice.js';

/** Datorie care nu poate fi plătită din bani lichizi. creditorId null = Banca. */
export function debtEquals(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.debtorId === b.debtorId && a.amount === b.amount && a.creditorId === b.creditorId && a.reason === b.reason;
}

class DebtException extends Error {
  constructor(debt) {
    super('debt');
    this.debt = debt;
  }
}

export function newJackpot(rng) {
  return { jackpotPool: 0, bankDrawsCount: 0, jackpotTarget: 10 + Math.min(8, Math.floor(rng() * 9)) };
}

// Reține impozitul după transferul brut, numai pentru o chirie efectiv încasată.
function withholdRent(state, owner, payerId, propertyId, gross, events) {
  const tax = Math.round(gross * rentTaxRate(state) / 100);
  const repayment = reduceLoan(owner, Math.round(gross * installmentRate(state) / 100));
  const amount = gross - tax - repayment;
  owner.money -= tax + repayment;
  owner.cumulativeRentProfit = (owner.cumulativeRentProfit ?? 0) + amount;
  if (gross > 0) owner.recentIncomes = [...(owner.recentIncomes ?? []), gross].slice(-20);
  const stats = copyStats(state.stats);
  statsFor(stats, propertyId).collected += amount;
  statsFor(stats, owner.id).collected += amount;
  events.push(`${owner.name} încasează net ${amount} ECU din chirie (${tax} ECU impozit ${rentTaxRate(state)}% în Fondul de Rezervă al Statului${repayment ? `, ${repayment} ECU rambursare credit` : ''}).`);
  if (repayment > 0 && owner.stateBailoutDebt === 0) {
    events.push(`Creditul lui ${owner.name} a fost stins integral, iar gajul a fost ridicat.`);
  }
  return {
    stats, jackpotPool: state.jackpotPool + tax,
    rentReceipt: { payerId, ownerId: owner.id, amount, tax, taxRate: rentTaxRate(state), repayment, n: (state.rentReceipt?.n ?? 0) + 1 },
  };
}

const MAX_CHAIN = 4;

export class TurnEngine {
  /**
   * @param {object} catalog  rezultatul loadCatalog()
   * @param {() => number} rng  generatorul pentru pachete (inject pentru teste)
   */
  constructor(catalog, rng = Math.random) {
    this.board = catalog.board;
    this.actions = catalog.actions;
    this.lotoDeck = new CardDeck(catalog.loto, rng);
    this.telexDeck = new CardDeck(catalog.telex, rng);
    this.rng = rng;
  }

  /** Unul sau două zaruri: pionul merge cu suma. Trecerea peste START aduce bonusul. */
  playTurn(state, playerIndex, dice) {
    if (!(dice.length >= 1 && dice.length <= 2 && dice.every((d) => d >= 1 && d <= 6))) {
      throw new Error(`Unul sau două zaruri, valori 1..6: ${dice}`);
    }
    const steps = dice.reduce((a, b) => a + b, 0);
    const ctx = new Ctx(this, state);
    const player = ctx.players[playerIndex];

    if (player.skipTurns > 0) {
      ctx.players[playerIndex] = { ...player, skipTurns: player.skipTurns - 1 };
      ctx.log(`${player.name} stă o tură`);
      return ctx.result(state);
    }
    if (this.isWaitingAtHouse(state, playerIndex)) {
      ctx.log(`${player.name} așteaptă la Casa de Odihnă: iese primul cel care a ajuns înaintea lui`);
      return ctx.result(state);
    }

    const raw = player.position + steps;
    if (raw >= this.board.length) ctx.completeLap(playerIndex);
    ctx.moveTo(playerIndex, raw % this.board.length);
    ctx.log(`${player.name} a dat ${dice.join('+')}`);
    try {
      this.resolveLanding(ctx, playerIndex, 0);
    } catch (e) {
      if (!(e instanceof DebtException)) throw e;
      ctx.pending = e.debt;
      ctx.log(`Fonduri insuficiente: ${e.debt.debtorId} datorează ${e.debt.amount} (${e.debt.reason})`);
    }
    return ctx.result(state);
  }

  /** Casa de Odihnă: cine a ajuns primul iese primul. */
  isWaitingAtHouse(state, playerIndex) {
    const p = state.players[playerIndex];
    if (p.skipTurns > 0 || p.houseSince === -1) return false;
    if (!(p.position >= 0 && p.position < this.board.length) || this.board[p.position].type !== TILE.CASA) return false;
    return state.players.some((q) => q.id !== p.id && q.position === p.position && q.houseSince !== -1 && q.houseSince < p.houseSince);
  }

  /** Tura unui jucător cu ture de pierdut: scade una, fără zar și fără plăți. */
  skipTurn(state, playerIndex) {
    const ctx = new Ctx(this, state);
    const p = ctx.players[playerIndex];
    if (!(p.skipTurns > 0)) throw new Error(`${p.name} nu are ture de sărit`);
    ctx.players[playerIndex] = { ...p, skipTurns: p.skipTurns - 1 };
    ctx.log(`${p.name} staționează la Casa de Odihnă; ture rămase de sărit: ${p.skipTurns - 1}`);
    return ctx.result(state);
  }

  /** Mutarea cerută de un cartonaș TELEX: steps > 0 înainte, < 0 înapoi. */
  moveBy(state, playerIndex, steps) {
    const ctx = new Ctx(this, state);
    const player = ctx.players[playerIndex];
    const raw = player.position + steps;
    const n = this.board.length;
    if (steps > 0 && raw >= n) ctx.completeLap(playerIndex);
    ctx.moveTo(playerIndex, ((raw % n) + n) % n);
    try {
      this.resolveLanding(ctx, playerIndex, 1);
    } catch (e) {
      if (!(e instanceof DebtException)) throw e;
      ctx.pending = e.debt;
      ctx.log(`Fonduri insuficiente: ${e.debt.debtorId} datorează ${e.debt.amount} (${e.debt.reason})`);
    }
    return ctx.result(state);
  }

  /** Trage manual din pachetul 'LOTO' sau 'TELEX' și aplică efectele. */
  drawCard(state, playerIndex, kind) {
    const ctx = new Ctx(this, state);
    const player = ctx.players[playerIndex];
    if (kind === 'LOTO' && state.jackpotTarget != null && this.board[player.position]?.type === TILE.BANK) {
      const count = state.bankDrawsCount + 1;
      const gross = state.jackpotPool;
      if (count >= state.jackpotTarget && gross > 0) {
        const tax = Math.round(gross * 0.25);
        const net = gross - tax;
        ctx.bank += tax;
        player.money += net;
        const text = `Statul îți acordă excedentul bugetar, după ce își ia partea! Din ${gross} ECU brut, primești ${net} ECU net. Statul reține ${tax} ECU (25%).`;
        ctx.card = { kind, cardId: 'national-jackpot', outcome: 'GAIN', amount: net, destination: null, text };
        ctx.log(`${player.name} câștigă Fondul de Rezervă al Statului. ${text}`);
        return ctx.result({ ...state, ...newJackpot(this.rng) });
      }
      state = { ...state, bankDrawsCount: count };
    }
    try {
      // CatalinRobot: în majoritatea cazurilor scoate cartonașul cel mai bun pentru el din teanc
      const chooses = player.catalin && this.rng() < CATALIN_CONTROL;
      if (kind === 'LOTO') {
        const card = chooses ? this.lotoDeck.drawBest(lotoValue) : this.lotoDeck.draw();
        ctx.log(`${player.name} a tras din pachetul LOTO: ${card.text}`);
        const r = lotoResult(card);
        ctx.card = { kind: 'LOTO', text: card.text, outcome: r.outcome, amount: r.amount, destination: null, cardId: card.id };
        if (card.kind === 'W') ctx.bankPays(playerIndex, card.amount, 'LOTO');
        else if (card.kind === 'L') ctx.playerPaysBank(playerIndex, card.amount, 'LOTO');
      } else if (kind === 'TELEX') {
        const card = chooses ? this.telexDeck.drawBest(telexValue) : this.telexDeck.draw();
        ctx.log(`${player.name} a tras din pachetul TELEX: ${card.text}`);
        const effects = this.effectiveEffects(ctx, playerIndex, card);
        const r = telexResult(effects);
        ctx.card = {
          kind: 'TELEX',
          text: card.text,
          outcome: r.outcome,
          amount: r.amount,
          destination: this.destinationLine(ctx, playerIndex, card),
          cardId: card.id,
        };
        for (const e of effects) this.applyEffect(ctx, playerIndex, e);
      } else {
        throw new Error(`Pachet necunoscut: ${kind}`);
      }
    } catch (e) {
      if (!(e instanceof DebtException)) throw e;
      ctx.pending = e.debt;
      ctx.log(`Fonduri insuficiente: ${e.debt.debtorId} datorează ${e.debt.amount} (${e.debt.reason})`);
    }
    return ctx.result(state);
  }

  /** Plata explicită a chiriei. */
  payRent(state, due) {
    const ctx = new Ctx(this, state);
    const payer = ctx.indexOf(due.payerId);
    const owner = ctx.indexOf(due.ownerId);
    if (!(payer >= 0 && owner >= 0)) throw new Error('Jucător necunoscut în chirie');
    const prop = this.actions[due.propertyId];
    try {
      ctx.transfer(payer, owner, due.amount, `chirie ${prop.name}`);
      if (state.jackpotTarget != null) {
        const patch = withholdRent(state, ctx.players[owner], due.payerId, due.propertyId, due.amount, ctx.events);
        ctx.bank += patch.rentReceipt.repayment;
        ctx.stats = patch.stats;
        state = { ...state, ...patch };
      } else {
        ctx.recordCollected(due.propertyId, due.amount);
        state = { ...state, rentReceipt: { payerId: due.payerId, ownerId: due.ownerId, amount: due.amount, n: (state.rentReceipt?.n ?? 0) + 1 } };
      }
    } catch (e) {
      if (!(e instanceof DebtException)) throw e;
      ctx.pending = state.jackpotTarget != null ? { ...e.debt, propertyId: due.propertyId } : e.debt;
      ctx.log(`Fonduri insuficiente pentru chirie: datorie de ${e.debt.amount}`);
    }
    return ctx.result(state);
  }

  /** Refuzul unui titlu liber: taxa titlului se plătește Băncii. */
  declineOffer(state, offer) {
    if (offer.option.type !== 'TITLE') throw new Error('Doar titlurile libere pot fi refuzate cu taxă');
    const prop = this.actions[offer.propertyId];
    const ctx = new Ctx(this, state);
    const idx = ctx.indexOf(offer.playerId);
    if (idx < 0) throw new Error(`Jucător necunoscut: ${offer.playerId}`);
    ctx.log(`${ctx.players[idx].name} a refuzat cumpărarea ${prop.name}`);
    try {
      ctx.playerPaysBank(idx, prop.titleTax, `taxa titlului ${prop.name}`);
    } catch (e) {
      if (!(e instanceof DebtException)) throw e;
      ctx.pending = e.debt;
      ctx.log(`Fonduri insuficiente pentru taxa de refuz: datorie de ${e.debt.amount} către Bancă`);
    }
    return ctx.result(state);
  }

  /**
   * Stinge o datorie prin vânzări la Bancă (80%). Dacă nu mai există nimic de vândut și soldul
   * nu acoperă datoria, jucătorul falimentează și iese din joc.
   * @returns {{state, pending, bankrupt}}
   */
  settleDebt(state, debt, sales) {
    const events = [];
    const players = state.players.map((p) => ({ ...p, ownedProperties: { ...p.ownedProperties } }));
    let bank = state.bankMoney;

    const tx = { players, market: state.market, events };
    for (const sale of sales) {
      const idx = players.findIndex((p) => p.id === debt.debtorId);
      if (idx < 0) throw new Error(`Jucătorul ${debt.debtorId} nu mai este în joc`);
      const player = players[idx];
      const prop = this.actions[sale.propertyId];
      const level = player.ownedProperties[prop.id];
      if (level === undefined) throw new Error(`${player.name} nu deține ${prop.name}`);
      let value;
      // a vândut din propriile anexe: nu mai cumpără anexe până își reface rezerva (vezi endTurn)
      if (level > 0) player.annexRecovery = true;
      if (sale.annexIndex !== null && sale.annexIndex !== undefined) {
        if (sale.annexIndex !== level) throw new Error(`Anexele se vând în ordine inversă (nivel ${level})`);
        value = componentSaleValue(prop, level, player);
        player.ownedProperties[prop.id] = level - 1;
        if (player.paidPrices?.[prop.id]) {
          const receipts = { ...player.paidPrices[prop.id] };
          delete receipts[level];
          player.paidPrices = { ...player.paidPrices, [prop.id]: receipts };
        }
        events.push(`Jucătorul ${player.name} a lichidat o anexă la ${prop.name}.`);
      } else {
        value = wholeSaleValue(prop, level, player);
        delete player.ownedProperties[prop.id];
        if (tx.market || player.paidPrices?.[prop.id]) {
          player.paidPrices = { ...player.paidPrices };
          delete player.paidPrices[prop.id];
          changeRate(tx, idx, 2, `Revenire la stat: ${prop.name}`);
        }
        const what = level === 0 ? 'titlul' : `întreaga acțiune (titlu + ${level} anexe)`;
        events.push(`${player.name} a vândut ${what} ${prop.name} la Bancă (+${value})`);
      }
      const pledged = player.stateBailoutCollateral?.includes(prop.id);
      const recovered = pledged ? reduceLoan(player, value) : 0;
      if (pledged && player.ownedProperties[prop.id] == null) {
        player.stateBailoutCollateral = player.stateBailoutCollateral.filter(id => id !== prop.id);
      }
      if (recovered) events.push(`Banca reține ${recovered} ECU din vânzarea gajului lui ${player.name} pentru rambursarea creditului.`);
      player.money += value - recovered;
      bank -= value - recovered;
    }

    const idx = players.findIndex((p) => p.id === debt.debtorId);
    const debtor = players[idx];
    const credit = (amount) => {
      const owner = players.find(p => p.id === debt.creditorId);
      if (!owner) {
        if (debt.reason === fineReason && state.jackpotTarget != null) state = { ...state, jackpotPool: state.jackpotPool + amount };
        else bank += amount;
        return;
      }
      owner.money += amount;
      // Salvările anterioare păstrau doar motivul datoriei.
      const propertyId = debt.propertyId ?? Object.keys(owner.ownedProperties)
        .find(id => debt.reason === `chirie ${this.actions[id]?.name}`);
      if (propertyId && state.jackpotTarget == null) {
        state = { ...state, rentReceipt: { payerId: debtor.id, payerName: debtor.name, ownerId: owner.id, amount, n: (state.rentReceipt?.n ?? 0) + 1 } };
      } else if (propertyId) {
        const patch = withholdRent(state, owner, debtor.id, propertyId, amount, events);
        patch.rentReceipt.payerName = debtor.name;
        bank += patch.rentReceipt.repayment;
        state = { ...state, ...patch };
      }
    };
    if (debtor.money >= debt.amount) {
      debtor.money -= debt.amount;
      credit(debt.amount);
      events.push(`${debtor.name} a achitat ${debt.amount} (${debt.reason})`);
      return {
        state: { ...state, ...(tx.market && { market: tx.market }), players, bankMoney: bank, history: [...state.history, ...events] },
        pending: null,
        bankrupt: false,
      };
    }

    if (Object.keys(debtor.ownedProperties).length > 0) {
      return {
        state: { ...state, ...(tx.market && { market: tx.market }), players, bankMoney: bank, history: [...state.history, ...events] },
        pending: debt,
        bankrupt: false,
      };
    }

    // Faliment: nimic de vândut, soldul merge la creditor, jucătorul iese din joc.
    const remaining = debtor.money;
    credit(remaining);
    players.splice(idx, 1);
    events.push(`FALIMENT: ${debtor.name} a fost eliminat; restul de ${remaining} merge la ${debt.creditorId ?? 'Bancă'}`);
    return {
      state: { ...state, ...(tx.market && { market: tx.market }), players, bankMoney: bank, history: [...state.history, ...events] },
      pending: null,
      bankrupt: true,
    };
  }

  /** Aplică oferta acceptată (cumpărare titlu sau anexă). Aruncă eroare dacă nu e validă. */
  applyBuy(state, offer) {
    const idx = state.players.findIndex((p) => p.id === offer.playerId);
    if (idx < 0) throw new Error(`Jucător necunoscut: ${offer.playerId}`);
    const prop = this.actions[offer.propertyId];
    const buyer = state.players[idx];
    const players = state.players.map((p) => ({ ...p, ownedProperties: { ...p.ownedProperties } }));
    let bank = state.bankMoney;
    let event;
    if (offer.option.type === 'ANNEX' && active(state,'construction_freeze')) throw new Error('Construirea anexelor este suspendată');
    const levelBought = offer.option.type === 'TITLE' ? 0 : offer.option.annex.index;
    const price = purchasePrice(state, buyer, prop, levelBought);
    const opt = offer.option;

    if (opt.type === 'TITLE') {
      if (this.ownerOf(state, prop.id) !== null) throw new Error(`${prop.name} are deja proprietar`);
      if (buyer.money < price) throw new Error('Fonduri insuficiente pentru titlu');
      players[idx].money = buyer.money - price;
      players[idx].ownedProperties[prop.id] = 0;
      if (!state.purchasedTitles?.includes(prop.id)) {
        state = { ...state, purchasedTitles: [...(state.purchasedTitles ?? []), prop.id] };
      }
      bank += price;
      event = `${buyer.name} a cumpărat titlul ${prop.name} (${price})`;
    } else {
      const owner = this.ownerOf(state, prop.id);
      if (!owner || owner.id !== buyer.id) throw new Error('Doar proprietarul titlului poate cumpăra anexe');
      const level = buyer.ownedProperties[prop.id];
      if (!Number.isFinite(nextAnnex(prop, level)?.price)) throw new Error('Anexa nu are preț de cumpărare');
      if (opt.annex.index !== level + 1) throw new Error('Anexa trebuie cumpărată în ordine');
      if (buyer.money < price) throw new Error('Fonduri insuficiente pentru anexă');
      players[idx].money = buyer.money - price;
      players[idx].ownedProperties[prop.id] = level + 1;
      bank += price;
      event = `Jucătorul ${buyer.name} a investit într-o anexă la ${prop.name}.`;
    }
    const tx = { players, market: state.market, events: [event] };
    if (tx.market || buyer.paidPrices?.[prop.id] || (levelBought && price !== prop.annexes[levelBought - 1].price)) {
      const previous = levelBought ? buyer.paidPrices?.[prop.id] : {};
      players[idx].paidPrices = { ...buyer.paidPrices, [prop.id]: { ...previous, [levelBought]: price } };
      if (!levelBought && linksToPortfolio(buyer, this.actions, prop)) changeRate(tx, idx, -2, `Privatizare cu sinergie: ${prop.name}`);
      else if (levelBought === prop.annexes.length) changeRate(tx, idx, -2, `Modernizare completă la ${prop.name}`);
    }
    return { ...state, ...(tx.market && { market: tx.market }), players, bankMoney: bank, history: [...state.history, ...tx.events] };
  }

  ownerOf(state, propertyId) {
    return state.players.find((p) => Object.prototype.hasOwnProperty.call(p.ownedProperties, propertyId)) ?? null;
  }

  resolveLanding(ctx, idx, depth) {
    if (depth > MAX_CHAIN) return;
    const player = ctx.players[idx];
    const tile = this.board[player.position];
    switch (tile.type) {
      case TILE.START:
        break;
      case TILE.PROPERTY:
        this.landOnProperty(ctx, idx, tile.propertyId);
        break;
      case TILE.LOTO:
        ctx.pendingDraw = 'LOTO';
        break;
      case TILE.TELEX:
        ctx.pendingDraw = 'TELEX';
        break;
      case TILE.BANK:
        ctx.bankPays(idx, GameRules.BANK_INTEREST, 'dobândă de la BANCA');
        ctx.pendingDraw = tile.drawOnLanding ?? null;
        break;
      case TILE.BANK_DIVIDEND:
        ctx.bankPays(idx, GameRules.DIVIDEND, 'dividende de la BANCA');
        break;
      case TILE.SALA:
        // Păstrează extragerea în așteptare și dacă taxa declanșează lichidarea.
        ctx.pendingDraw = tile.drawOnLanding ?? null;
        ctx.playerPaysBank(idx, GameRules.SALA_CONSFATUIRI_FEE, 'SALA CONSFĂTUIRI');
        break;
      case TILE.CASA:
        if (tile.estateTax) {
          ctx.houseTax = { playerId: player.id };
          break;
        }
        ctx.setSkip(idx, GameRules.CASA_ODIHNA_SKIP_TURNS, 'CASA DE ODIHNĂ');
        ctx.markHouseArrival(idx);
        break;
      case TILE.RECHEMAT:
        ctx.log(`${player.name} este rechemat urgent la START (fără bonus)`);
        ctx.moveTo(idx, GameRules.START_POSITION);
        if (ctx.market) {
          ctx.players[idx].recallPending = !player.recallPending;
          if (player.recallPending) startAdjustment(ctx, idx, true, this.rng);
        }
        break;
      default:
        break;
    }
  }

  landOnProperty(ctx, idx, propertyId) {
    const prop = this.actions[propertyId];
    if (!prop) return;
    const buyer = ctx.players[idx];
    const owner = ctx.ownerOf(propertyId);
    if (owner === null) {
      ctx.offer = { playerId: buyer.id, propertyId, option: { type: 'TITLE', price: purchasePrice(ctx, buyer, prop) } };
    } else if (owner.id === buyer.id) {
      const annex = nextAnnex(prop, owner.ownedProperties[propertyId]);
      if (annex && !active(ctx,'construction_freeze')) ctx.offer = { playerId: buyer.id, propertyId, option: { type: 'ANNEX', annex: { ...annex, price: purchasePrice(ctx, buyer, prop, annex.index) } } };
    } else {
      const level = owner.ownedProperties[propertyId];
      ctx.recordVisit(propertyId, buyer.id);
      const amount = effectiveRent(ctx, prop, level);
      if (!amount && active(ctx,'transport_strike')) {
        ctx.log(`${buyer.name} nu plătește chirie la ${prop.name}: greva transportatorilor.`);
        return;
      }
      ctx.rentDue = {
        payerId: buyer.id,
        ownerId: owner.id,
        propertyId,
        amount,
      };
    }
  }

  /**
   * Scutirea casei: dacă numele companiei de pe cartonaș e scris cu pixul (handwritten) și
   * jucătorul care trage deține chiar compania, nu plătește nimic.
   */
  effectiveEffects(ctx, idx, card) {
    if (!card.handwritten) return card.effects;
    const pay = card.effects.find((e) => e.type === 'pay_owner_or_bank');
    if (!pay) return card.effects;
    const owner = ctx.ownerOf(pay.propertyId);
    if (!owner || owner.id !== ctx.players[idx].id) return card.effects;
    const company = this.actions[pay.propertyId]?.name ?? pay.propertyId;
    ctx.log(`${ctx.players[idx].name} nu plătește nimic: ${company} îi aparține (scris cu pixul pe cartonaș)`);
    return card.effects.filter((e) => e.type !== 'pay_owner_or_bank');
  }

  destinationLine(ctx, idx, card) {
    const pay = card.effects.find((e) => e.type === 'pay_owner_or_bank' || e.type === 'pay_bank');
    if (!pay) return null;
    if (pay.type === 'pay_bank') return 'Banii se achită către: Banca';
    const company = this.actions[pay.propertyId]?.name ?? pay.propertyId;
    const owner = ctx.ownerOf(pay.propertyId);
    const me = ctx.players[idx];
    if (!owner) return `Banii se achită către: Banca (${company} nu e privatizată)`;
    if (owner.id === me.id && card.handwritten) return `Nu plătești nimic: ${company} îți aparține`;
    if (owner.id === me.id) return `Banii se achită către: Banca (${company} e a ta)`;
    return `Banii se achită către: ${owner.name} (proprietar ${company})`;
  }

  applyEffect(ctx, idx, effect) {
    switch (effect.type) {
      case 'market':
        changeRate(ctx, idx, effect.delta, effect.reason);
        break;
      case 'pay_bank':
        ctx.playerPaysBank(idx, effect.amount, 'TELEX');
        break;
      case 'pay_owner_or_bank': {
        const owner = ctx.ownerOf(effect.propertyId);
        if (owner && owner.id !== ctx.players[idx].id) {
          ctx.transfer(idx, ctx.indexOf(owner.id), effect.amount, 'TELEX (proprietar)');
        } else {
          ctx.playerPaysBank(idx, effect.amount, 'TELEX (bancă)');
        }
        break;
      }
      case 'receive_bank':
        ctx.bankPays(idx, effect.amount, 'TELEX');
        break;
      case 'receive_from_each_player': {
        const debts = [];
        ctx.players.forEach((_, i) => {
          if (i === idx) return;
          try {
            ctx.transfer(i, idx, effect.amount, 'TELEX (contribuție)');
          } catch (e) {
            if (!(e instanceof DebtException)) throw e;
            debts.push(e.debt);
          }
        });
        if (debts.length) {
          const [first, ...next] = debts;
          throw new DebtException({ ...first, next });
        }
        break;
      }
      case 'move':
        // Pionul rămâne pe TELEX cât se vede cartonașul; mutarea se face după confirmare (moveBy).
        ctx.pendingMove = effect.steps;
        ctx.log(`${ctx.players[idx].name} va muta ${effect.steps > 0 ? 'înainte' : 'înapoi'} ${Math.abs(effect.steps)} căsuțe`);
        break;
      case 'skip_turns':
        ctx.setSkip(idx, effect.turns, 'TELEX');
        break;
      default:
        break;
    }
  }
}

/** Statistica unei proprietăți: de câte ori a aterizat fiecare jucător și cât s-a încasat. */
export function statsFor(stats, propertyId) {
  if (!stats[propertyId]) stats[propertyId] = { visits: {}, collected: 0 };
  return stats[propertyId];
}

function copyStats(stats) {
  const out = {};
  for (const [pid, s] of Object.entries(stats ?? {})) out[pid] = { visits: { ...s.visits }, collected: s.collected };
  return out;
}

/** Stare de lucru pentru o tură: modificările se acumulează aici, apoi se produce un state nou. */
class Ctx {
  constructor(engine, state) {
    this.engine = engine;
    this.players = state.players.map((p) => ({ ...p, ownedProperties: { ...p.ownedProperties } }));
    this.bank = state.bankMoney;
    this.stats = copyStats(state.stats);
    this.offer = null;
    this.events = [];
    this.pending = null;
    this.rentDue = null;
    this.card = null;
    this.pendingMove = null;
    this.pendingDraw = null;
    this.market = state.market;
    this.original = state;
    this.activeEmergencyDecree = state.activeEmergencyDecree;
  }

  log(text) {
    this.events.push(text);
  }

  indexOf(playerId) {
    return this.players.findIndex((p) => p.id === playerId);
  }

  ownerOf(propertyId) {
    return this.players.find((p) => Object.prototype.hasOwnProperty.call(p.ownedProperties, propertyId)) ?? null;
  }

  moveTo(idx, position) {
    const player = this.players[idx];
    const houseSince = this.engine.board[position]?.type === TILE.CASA ? player.houseSince : -1;
    this.players[idx] = { ...player, position, houseSince };
  }

  /** Un adversar a aterizat pe proprietatea [propertyId] (înainte de plata chiriei). */
  recordVisit(propertyId, playerId) {
    const s = statsFor(this.stats, propertyId);
    s.visits[playerId] = (s.visits[playerId] ?? 0) + 1;
  }

  /** Chirie efectiv încasată de proprietar pe [propertyId]. */
  recordCollected(propertyId, amount) {
    statsFor(this.stats, propertyId).collected += amount;
  }

  setSkip(idx, turns, reason) {
    this.players[idx] = { ...this.players[idx], skipTurns: turns };
    this.log(`${this.players[idx].name} pierde ${turns} ture (${reason})`);
  }

  /** Ștampilează sosirea la Casa de Odihnă: ordinea de ieșire e cea a sosirii. */
  markHouseArrival(idx) {
    const next = Math.max(0, ...this.players.map((p) => p.houseSince)) + 1;
    this.players[idx] = { ...this.players[idx], houseSince: next };
  }

  completeLap(idx) {
    const p = this.players[idx];
    if (p.stateBailoutDebt > 0 && ++p.bailoutStartCount === p.bailoutDeadlineStarts) {
      this.log(`Creditul lui ${p.name} este restant. Garanțiile pot fi executate la Bancă.`);
    }
    if (this.original.nextDecreeStartTarget != null) {
      p.passStartCount++;
      if (!this.activeEmergencyDecree && p.passStartCount >= this.original.nextDecreeStartTarget) {
        this.activeEmergencyDecree = chooseDecree(this.original, this.engine.rng);
        const {title,description} = this.activeEmergencyDecree;
        this.log(`Ediție specială: ${title}. ${description}`);
      }
      if (active(this,'cash_solidarity_tax') && p.money > 40000) {
        const tax = Math.round(p.money * 0.10);
        p.money -= tax;
        this.solidarityTax = tax;
        this.log(`${p.name} virează ${tax} ECU în Fondul Statului (taxă de solidaritate).`);
      }
    }
    this.bankPays(idx, GameRules.START_BONUS * (active(this,'double_start_bonus') ? 2 : 1), 'trecere prin START');
    if (this.market) {
      this.players[idx].recallPending = false;
      startAdjustment(this, idx, false, this.engine.rng);
    }
  }

  bankPays(idx, amount, reason) {
    this.bank -= amount;
    this.players[idx] = { ...this.players[idx], money: this.players[idx].money + amount };
    this.log(`${this.players[idx].name} primește ${amount} de la bancă (${reason})`);
  }

  playerPaysBank(idx, amount, reason) {
    if (amount === 0) return;
    if (this.players[idx].money < amount) {
      throw new DebtException({ debtorId: this.players[idx].id, amount, creditorId: null, reason });
    }
    this.players[idx] = { ...this.players[idx], money: this.players[idx].money - amount };
    this.bank += amount;
    this.log(`${this.players[idx].name} a achitat automat ${amount} către Bancă (${reason})`);
  }

  transfer(from, to, amount, reason) {
    if (from === to || amount === 0) return;
    if (this.players[from].money < amount) {
      throw new DebtException({ debtorId: this.players[from].id, amount, creditorId: this.players[to].id, reason });
    }
    this.players[from] = { ...this.players[from], money: this.players[from].money - amount };
    this.players[to] = { ...this.players[to], money: this.players[to].money + amount };
    this.log(`${this.players[from].name} a achitat automat ${amount} lui ${this.players[to].name} (${reason})`);
  }

  result(original) {
    const state = {
      ...original,
      ...(original.nextDecreeStartTarget != null && {activeEmergencyDecree:this.activeEmergencyDecree}),
      ...(this.solidarityTax && {jackpotPool:original.jackpotPool + this.solidarityTax}),
      ...(this.houseTax && { houseTax: this.houseTax }),
      players: this.players.map((p) => ({ ...p })),
      bankMoney: this.bank,
      history: [...original.history, ...this.events],
      stats: this.stats,
      ...(this.market && { market: this.market }),
    };
    return {
      state,
      offer: this.offer,
      events: [...this.events],
      debt: this.pending,
      rentDue: this.rentDue,
      card: this.card,
      pendingMove: this.pendingMove,
      pendingDraw: this.pendingDraw,
    };
  }
}
