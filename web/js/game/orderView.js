import { drawStatus } from '../core/turnOrder.js';
import { PAWN_BY_KEY } from '../core/model.js';
import { sound } from '../audio.js';
import { el, clear } from '../ui/dom.js';
import { DieView, ROLL_ANIM_MS } from './dieView.js';

const RESULT_MS = 2800;
const BOT_MS = 760;

export class OrderView {
  constructor(game, exit) {
    this.game = game;
    const die = el('div', { class: 'die', 'aria-label': 'Zar de start' }, el('div', { class: 'die-face' }));
    this.die = new DieView(die, null, { faceOn: true });
    this.phase = el('span', { class: 'order-phase' });
    this.hint = el('p', { class: 'order-hint' });
    this.rows = el('ol', { class: 'order-seats' });
    this.name = el('strong', { class: 'order-current' });
    this.caption = el('span', { class: 'order-caption' });
    this.action = el('button', { class: 'order-roll', type: 'button', onclick: () => this.roll() },
      el('span', { class: 'order-die-holder' }, die),
      el('span', { class: 'order-cta' }, this.caption));
    this.root = el('section', { class: 'modal order-panel', role: 'dialog', 'aria-modal': 'true',
      'aria-labelledby': 'order-title' },
      el('header', {}, el('h2', { id: 'order-title', text: 'Ordinea de joc' }),
        el('button', { class: 'order-exit', type: 'button', text: game.isOnline ? 'Părăsește camera' : 'Înapoi la meniu', onclick: exit })),
      this.hint,
      el('div', { class: 'order-body' },
        el('div', { class: 'order-stage', 'aria-live': 'polite' }, this.phase, this.name, this.action),
        this.rows));
    this.serial = drawStatus(game.orderDraw).serial;
  }

  roll() {
    const g = this.game;
    if (this.action.disabled || !g.orderDraw || !this.canRoll()) return;
    this.action.disabled = true;
    sound.unlock();
    if (g.isGuest) {
      this.caption.textContent = 'Se confirmă…';
      this.retry = setTimeout(() => {
        this.retry = null;
        this.showTurn();
      }, 6000);
    }
    g.rollForOrder();
  }

  canRoll() {
    const g = this.game;
    return !!drawStatus(g.orderDraw).pending && !g.currentPlayer.isBot &&
      (!g.isOnline || g.currentPlayer.id === g.myPlayerId);
  }

  update() {
    const g = this.game;
    const { last, scores } = g.orderDraw;
    const { serial } = drawStatus(g.orderDraw);
    // Schimbarea gazdei sau a unui loc în robot nu repetă ultima animație.
    const key = [serial, g.isGuest, ...g.game.players.map(p => p.isBot)].join('|');
    if (this.key === key) return;
    this.key = key;
    clearTimeout(this.timer);
    clearTimeout(this.retry);
    this.retry = null;
    this.die.cancelRoll();
    if (serial === this.serial || last == null) {
      this.showTurn();
      return;
    }
    this.serial = serial;
    const value = scores[last].at(-1);
    this.action.disabled = true;
    this.rows.querySelector('.is-latest')?.classList.remove('is-latest');
    this.phase.textContent = 'Aruncă';
    this.name.textContent = this.name.title = g.game.players[last].name;
    this.caption.textContent = 'Se aruncă zarul…';
    sound.dice();
    // Cu animațiile oprite, nu arătăm fața aruncării anterioare sub numele nou.
    const spinning = this.die.startRolling(value);
    this.die.root.classList.toggle('is-unrolled', !spinning);
    this.timer = setTimeout(() => this.showTurn(), ROLL_ANIM_MS);
  }

  showTurn() {
    const g = this.game;
    const players = g.game.players;
    const { scores, last } = g.orderDraw;
    const { pending, order } = drawStatus(g.orderDraw);
    const tie = pending?.round > 0;
    const lead = players[order[0]];
    const selected = pending?.next ?? order[0];
    const current = players[selected];
    const done = !pending;
    this.root.classList.toggle('order-complete', done);
    // Rezultatul aparține celui care tocmai a aruncat, inclusiv la ultima
    // departajare. Butonul și chenarul indică separat cine urmează.
    const roller = last == null ? current : players[last];
    this.phase.textContent = last == null ? 'La rând' : 'Ultima aruncare';
    this.name.textContent = this.name.title = roller.name;
    this.die.root.classList.toggle('is-unrolled', last == null);
    if (last == null) this.die.root.setAttribute('aria-label', this.die.label);
    else if (this.die.busy) this.die.stopRolling(scores[last].at(-1));
    else this.die.setFace(scores[last].at(-1));
    if (done) {
      this.hint.textContent = `${lead.name} începe. Urmează prima mutare de la START.`;
    } else if (tie) {
      const first = order.indexOf(pending.seats[0]) + 1;
      this.hint.textContent = `Egalitate la ${scores[selected].at(-1)}. Doar jucătorii de pe locurile ${first}–${first + pending.seats.length - 1} aruncă din nou.`;
    } else {
      this.hint.textContent = 'Fiecare aruncă un singur zar. Începe cine dă cel mai mult.';
    }
    clear(this.rows);
    order.forEach((seat, place) => {
      const p = players[seat];
      const pawn = PAWN_BY_KEY[p.color];
      const values = scores[seat];
      const results = el('span', { class: 'order-values', 'aria-label': values.join(', ') });
      if (values.length > 3) results.append('…');
      for (const v of values.slice(-3)) results.append(el('b', { text: v }));
      if (seat === last) results.lastElementChild.classList.add('is-latest');
      if (!values.length || (tie && pending.seats.includes(seat) && values.length === pending.round)) {
        results.append(el('i', { text: '–' }));
      }
      const row = el('li', { class: seat === selected ? 'is-current' : '', title: p.name },
        done ? el('span', { class: 'order-rank', text: place + 1 }) : null,
        el('img', { src: pawn.img, alt: pawn.name }),
        el('span', { class: 'order-player', text: p.name }),
        p.isBot ? el('small', { text: 'BOT' }) : null, results);
      row.style.setProperty('--seat', pawn.hex);
      this.rows.append(row);
    });
    this.action.disabled = !this.canRoll();
    const prompt = tie ? 'aruncă din nou' : 'aruncă zarul';
    this.caption.textContent = done ? `Începe ${lead.name}`
      : this.action.disabled ? `Urmează ${current.name}`
      : last == null ? 'Aruncă zarul' : `${current.name}, ${prompt}`;
    if (!this.action.disabled) this.action.focus({ preventScroll: true });
    if (g.isGuest) return;
    if (done) this.timer = setTimeout(() => g.finishOrder(), RESULT_MS);
    else if (current.isBot) this.timer = setTimeout(() => g.botNextAction(), BOT_MS);
  }

  destroy() {
    clearTimeout(this.timer);
    clearTimeout(this.retry);
    this.die.cancelRoll();
    clearTimeout(this.die.flashTimer);
  }
}
