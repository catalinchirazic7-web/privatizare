// Execută o intenție primită exact ca apăsarea butonului corespunzător. Port din MultiplayerBridge/ActionDispatcher.kt.
// Respinge evenimentele care nu corespund stării curente.

import { drawStatus } from '../core/turnOrder.js';
import { EV } from './protocol.js';

/**
 * @param {import('../game/game.js').Game} vm
 * @param {object} event   eveniment decodat (vezi protocol.js)
 * @param {(e: object) => number} dieFor  zarul: gazda își trage singură zarul
 * @returns {boolean} true dacă evenimentul a fost aplicat
 */
export function applyEvent(vm, event, dieFor = (e) => e.value) {
  const dialog = vm.activeDialog;
  const current = vm.currentPlayer;

  if (vm.orderDraw) {
    const { pending, serial } = drawStatus(vm.orderDraw);
    if (event.t !== EV.ORDER || !pending || event.serial !== serial ||
        event.playerId !== current?.id || current.isBot) return false;
    return vm.rollForOrder(dieFor(event));
  }

  // Datornicul lichidează chiar dacă nu e la rând (ex. contribuție TELEX primită de la el).
  if (event.t === EV.LOAN || event.t === EV.PREPAY) {
    if (vm.bankClient()?.id !== event.playerId) return false;
    return event.t === EV.LOAN ? vm.borrow(event.amount) : vm.prepay(event.amount, event.expectedDebt);
  }
  const isDebtorAction = (event.t === EV.SELL || event.t === EV.BANKRUPT);
  if (isDebtorAction) {
    if (dialog?.type !== 'DEBT' || dialog.debt.debtorId !== event.playerId) return false;
  } else {
    if (!current || event.playerId !== current.id) return false;
  }

  switch (event.t) {
    case EV.ANAF: return event.serial === (vm.game.fiscalNotice?.serial ?? 0) && vm.anaf(event.targetId);
    case EV.FORECLOSE: return dialog?.type === 'FORECLOSURE' && dialog.propertyId === event.propertyId && vm.decideForeclosure(event.accept);
    case EV.REST: return vm.chooseHouse(false);
    case EV.BYPASS: return vm.chooseHouse(true);
    case EV.HOUSE_OK: return vm.acknowledgeHouse();
    case EV.ROLL: {
      if (dialog || vm.turnAwaitingEnd) return false;
      // gazda aruncă singură zarurile: două, dacă jocul are 2 zaruri
      vm.roll(vm.diceCount === 2 ? [dieFor(event), dieFor(event)] : dieFor(event));
      return true;
    }
    case EV.BUY: {
      const offer = vm.pendingOffer;
      if (!offer || vm.propertyAtTile(event.tile) !== offer.propertyId) return false;
      if (event.count != null) return vm.buyAnnexes(event.count);
      if (current.money < (offer.option.type === 'TITLE' ? offer.option.price : offer.option.annex.price)) return false;
      vm.acceptOffer();
      return true;
    }
    case EV.DECLINE: {
      const offer = vm.pendingOffer;
      if (!offer || vm.propertyAtTile(event.tile) !== offer.propertyId) return false;
      vm.refuseOffer();
      return true;
    }
    case EV.ANNEX: {
      const propId = vm.propertyAtTile(event.tile);
      if (dialog?.type === 'BUY' && dialog.offer.option.type === 'ANNEX' && dialog.offer.propertyId === propId) {
        if (current.money < dialog.offer.option.annex.price) return false;
        vm.acceptOffer();
        return true;
      }
      if (!propId || !vm.turnAwaitingEnd || dialog) return false;
      vm.buyNextAnnex(propId);
      return true;
    }
    case EV.END: {
      if (dialog || !vm.turnAwaitingEnd) return false;
      vm.endTurn();
      return true;
    }
    case EV.RENT: {
      if (dialog?.type !== 'RENT') return false;
      vm.payRent();
      return true;
    }
    case EV.ACK: {
      if (dialog?.type === 'BANK_FEE') {
        vm.acknowledgeBankFee();
        return true;
      }
      if (dialog?.type === 'CARD') {
        vm.dismissCard();
        return true;
      }
      return false;
    }
    case EV.SELL: {
      const annexIndex = event.annexIndex ?? null;
      if (!vm.sellableFor(event.playerId).some(s => s.propertyId === event.propertyId && s.annexIndex === annexIndex)) return false;
      vm.settleDebt([{ propertyId: event.propertyId, annexIndex }]);
      return true;
    }
    case EV.DRAW: {
      if (vm.autoDrawReady || dialog?.type !== 'DRAW') return false;
      vm.drawCard();
      return true;
    }
    case EV.BANKRUPT: {
      vm.settleDebt([]);
      return true;
    }
    default:
      return false;
  }
}
