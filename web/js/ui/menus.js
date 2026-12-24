// Ecranele din afara jocului: meniul principal, configurarea, JOC ONLINE, camera de așteptare,
// regulamentul și dialogul „Despre”. Port din HomeScreen.kt, SetupScreen (GameScreen.kt),
// OnlineScreens.kt și RulesScreen.kt.

import { el, clear } from './dom.js';
import { storage } from '../storage.js';
import { sound } from '../audio.js';
import { PAWN_COLORS, PAWN_BY_KEY, PIECES, PIECE_ART, pieceFields } from '../core/model.js';
import { STARTING_MONEY_STEP, distributeStartingMoney, maxCustomStartingMoney } from '../core/rules.js';
import { ROOM_MODES, RoomRole } from '../online/protocol.js';
import { CONNECT_TIMEOUT_MS } from '../config.js';

const $ = (id) => document.getElementById(id);

/* ---------- Locurile: OM → ROBOT → CATALINROBOT → ROBOT UȘOR → OM ---------- */

function pieceIcon(piece, color) {
  const shape = PIECES.find(item => item.id === piece);
  if (!shape) return el('img', { src: PAWN_BY_KEY[color]?.img ?? PAWN_COLORS[0].img, alt: '' });
  const [x, y, w, h] = shape.rect;
  const icon = el('span', { class: 'piece-icon', role: 'img', 'aria-label': shape.label },
    el('span', { style: {
      aspectRatio: `${w}/${h}`, width: `${100 * w / Math.max(w, h)}%`,
      backgroundImage: `url("${PIECE_ART}")`, backgroundSize: `${125400 / w}% ${125400 / h}%`,
      backgroundPosition: `${100 * x / (1254 - w)}% ${100 * y / (1254 - h)}%`,
    } }));
  icon.style.setProperty('--pawn', PAWN_BY_KEY[color]?.hex ?? PAWN_COLORS[0].hex);
  return icon;
}

function piecePicker(piece, color, choose) {
  const options = [{ id: 'classic', label: 'Clasic' }, ...PIECES];
  const selected = options.find(item => item.id === piece) ?? options[0];
  return el('div', { class: 'piece-picker' },
    el('p', { class: 'hint', text: `Pion · ${selected.label}` }),
    el('div', { class: 'piece-list', role: 'group', 'aria-label': 'Forma pionului' },
      options.map(item => el('button', {
        type: 'button', class: 'piece-choice', title: item.label, 'aria-label': item.label,
        'aria-pressed': String(selected === item), 'data-piece': item.id,
        onclick: () => choose(item.id),
      }, pieceIcon(item.id, color)))),
  );
}

function seatLabel(seat) {
  if (!seat.isBot) return 'OM';
  if (seat.easy) return 'ROBOT UȘOR';
  return seat.catalin ? 'CATALINROBOT' : 'ROBOT';
}

function cycleSeat(seat) {
  if (!seat.isBot) { seat.isBot = true; seat.catalin = false; seat.easy = false; }
  else if (!seat.catalin && !seat.easy) seat.catalin = true;
  else if (seat.catalin) { seat.catalin = false; seat.easy = true; }
  else { seat.isBot = false; seat.easy = false; }
}

/* ---------- Ecranul principal ---------- */

export function initHome(app) {
  document.getElementById('app').addEventListener('click', event => {
    if (event.target.closest('.pregame .chip, .pregame .swatch, .seat-head button')) sound.step();
  }, true);
  $('btn-new').addEventListener('click', () => app.openSetup(1));
  $('btn-national').addEventListener('click', () => openExpansion(app, 'national'));
  $('btn-marea').addEventListener('click', () => openExpansion(app, 'marea'));
  $('btn-rapid').addEventListener('click', () => app.openSetup(1, true));
  $('btn-new-dice').addEventListener('click', () => app.openSetup(2));
  $('btn-online').addEventListener('click', () => app.openOnline());
  $('btn-rules').addEventListener('click', () => app.show('rules'));
  $('btn-exit').addEventListener('click', () => app.show('outro'));
  $('btn-resume').addEventListener('click', () => app.continueGame());
  $('btn-about').addEventListener('click', () => openAbout(app));
}

export function refreshHome() {
  $('btn-resume').hidden = !storage.loadGame();
}

function openModal(app, node) {
  const root = $('modal-root');
  clear(root);
  root.append(node);
  root.hidden = false;
  root.onclick = (e) => {
    if (e.target === root) closeModal();
  };
}

export function closeModal() {
  const root = $('modal-root');
  root.hidden = true;
  clear(root);
  root.onclick = null;
}

function openExpansion(app, layout) {
  const choices = [
    ['Joc normal', 'primary', () => app.openSetup(1, false, layout)],
    ['Mod rapid', 'rapid', () => app.openSetup(1, true, layout)],
    ['Joc cu două zaruri', 'yellow', () => app.openSetup(2, false, layout)],
    ['Joc online', 'yellow', () => app.openOnline(layout)],
  ];
  openModal(app, el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'marea-title' },
    el('h3', { id: 'marea-title' },
      layout === 'national' ? el('img', { class: 'ico-sm', src: 'assets/sigla-nationala.svg', alt: '' }) : null,
      ROOM_MODES[layout].label),
    layout === 'national' ? el('label', null, el('input', { type: 'checkbox',
      checked: localStorage.getItem('privatizare.personalMarket') !== 'off',
      onchange: e => localStorage.setItem('privatizare.personalMarket', e.target.checked ? 'on' : 'off') }),
      ' Inflație personală și sinergii industriale') : null,
    layout === 'national' ? el('label', null, el('input', { type: 'checkbox',
      checked: localStorage.getItem('privatizare.marketBanner') !== 'off',
      onchange: e => localStorage.setItem('privatizare.marketBanner', e.target.checked ? 'on' : 'off') }),
      ' Afișează notificările economice') : null,
    el('div', { class: 'mode-options' }, choices.map(([label, style, choose]) =>
      el('button', { class: `btn ${style} wide`, type: 'button', text: label, onclick: () => { closeModal(); choose(); } }),
    )),
    el('div', { class: 'actions' }, el('button', { class: 'btn ghost', type: 'button', text: 'Înapoi', onclick: closeModal })),
  ));
}

function openAbout(app) {
  openModal(app, el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
    el('h3', null, el('img', { class: 'ico-sm', src: 'img/logo_privatizare.webp', alt: '' }), el('span', { text: 'Privatizare' })),
    el('p', { class: 'muted', text: 'Joc de societate românesc' }),
    el('hr'),
    el('p', { text: 'Joc de societate românesc, pentru tineret și adulți. Se joacă în 2–4 persoane.' }),
    el('p', { html: '<strong>Proiect independent realizat de Chirazic Catalin</strong>' }),
    el('p', { class: 'muted', text: 'Contact: catalinchirazic7@gmail.com' }),
    el('p', { class: 'muted', text: document.querySelector('.version').textContent }),
    el('div', { class: 'actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Închide', onclick: closeModal })),
  ));
}

/* ---------- Configurare ---------- */

const SEAT_COUNT_OPTIONS = [2, 3, 4];
const TIME_OPTIONS = [null, 30, 60, 90];

export class SetupView {
  constructor(app) {
    this.app = app;
    const saved = storage.loadSetup();
    this.count = saved?.count ?? 2;
    this.money = saved?.money ?? null;          // null = „Maxim”
    this.time = saved?.time ?? null;            // null = fără limită
    this.dice = saved?.dice === 2 ? 2 : 1;      // 1 zar (implicit) sau 2 zaruri (mod nou, doar local)
    this.layout = saved?.layout === 'new' ? 'new' : 'old';   // tabla veche (implicit) sau tabla nouă
    const defaults = PAWN_COLORS.slice(0, 4).map((c) => c.key);
    this.seats = [0, 1, 2, 3].map((i) => ({
      name: saved?.seats?.[i]?.name ?? `Jucător ${i + 1}`,
      colorKey: saved?.seats?.[i]?.colorKey ?? defaults[i],
      ...pieceFields(saved?.seats?.[i]?.piece),
      isBot: saved?.seats?.[i]?.isBot ?? false,
      catalin: saved?.seats?.[i]?.catalin ?? false,   // CatalinRobot (doar când isBot)
      easy: saved?.seats?.[i]?.easy ?? false,         // robot ușor (doar când isBot)
    }));
    this.bind();
  }

  bind() {
    $('btn-start-game').addEventListener('click', () => this.start());
  }

  active() {
    return this.seats.slice(0, this.count);
  }

  valid() {
    const seats = this.active();
    const colors = new Set(seats.map((s) => s.colorKey));
    return seats.every((s) => s.name.trim().length > 0) && colors.size === seats.length && seats.some((s) => !s.isBot);
  }

  render() {
    const cap = maxCustomStartingMoney(this.count);
    if (this.money != null && this.money > cap) this.money = null;

    const count = $('setup-count');
    clear(count);
    for (const n of SEAT_COUNT_OPTIONS) {
      count.append(el('button', {
        'aria-pressed': String(Boolean(n === this.count)), class: `btn chip ${n === this.count ? 'chip-on' : ''}`, type: 'button', text: String(n),
        onclick: () => { this.count = n; this.render(); },
      }));
    }

    const dice = $('setup-dice');
    clear(dice);
    for (const n of this.expansion ? [this.dice] : [1, 2]) {
      dice.append(el('button', {
        'aria-pressed': String(Boolean(n === this.dice)), class: `btn chip ${n === this.dice ? 'chip-on' : ''}`, type: 'button', text: n === 1 ? '1 zar' : '2 zaruri',
        disabled: this.expansion || undefined, title: this.expansion ? 'Fixat de modul de joc ales' : undefined,
        onclick: () => { this.dice = n; this.render(); },
      }));
    }

    const board = $('setup-board');
    clear(board);
    const layouts = this.expansion ? [[this.expansion, ROOM_MODES[this.expansion].label]] : [['old', 'Tablă veche'], ['new', 'Tablă nouă']];
    for (const [key, label] of layouts) {
      board.append(el('button', {
        'aria-pressed': String(Boolean(this.expansion || key === this.layout)), class: `btn chip ${this.expansion || key === this.layout ? 'chip-on' : ''}`, type: 'button', text: label,
        disabled: this.expansion || undefined, title: this.expansion ? 'Fixat de modul de joc ales' : undefined,
        onclick: () => { this.layout = key; this.render(); },
      }));
    }

    const time = $('setup-time');
    clear(time);
    for (const t of TIME_OPTIONS) {
      time.append(el('button', {
        'aria-pressed': String(Boolean(t === this.time)), class: `btn chip ${t === this.time ? 'chip-on' : ''}`, type: 'button', text: t == null ? 'Fără limită' : `${t} min`,
        onclick: () => { this.time = t; this.render(); },
      }));
    }

    const money = $('setup-money');
    clear(money);
    const options = [null];
    for (let v = STARTING_MONEY_STEP; v <= maxCustomStartingMoney(2); v += STARTING_MONEY_STEP) options.push(v);
    for (const v of options) {
      money.append(el('button', {
        'aria-pressed': String(Boolean(v === this.money)), class: `btn chip ${v === this.money ? 'chip-on' : ''}`, type: 'button', text: v == null ? 'Maxim' : `${v / 1000}k`,
        disabled: v > cap, title: v > cap ? 'Depășește bugetul pentru numărul ales de jucători' : undefined,
        onclick: () => { this.money = v; this.render(); },
      }));
    }

    const seats = $('setup-seats');
    clear(seats);
    this.active().forEach((seat, i) => {
      const card = el('div', { class: 'seat' },
        el('div', { class: 'seat-head' },
          el('strong', { text: `Locul ${i + 1}` }),
          el('button', {
            class: 'btn ghost small role-badge', 'data-bot': String(seat.isBot), type: 'button', text: seatLabel(seat),
            onclick: () => { cycleSeat(seat); this.render(); },
          }),
        ),
        el('label', { class: 'field-label', text: 'Nume' },
          el('input', {
            value: seat.name, maxlength: 14, autocomplete: 'off',
            oninput: (e) => { seat.name = e.target.value; this.updateStart(); },
          }),
        ),
        el('p', { class: 'hint', text: 'Culoarea jucătorului' }),
        el('div', { class: 'swatches' }, PAWN_COLORS.map((c) => el('button', {
          class: 'swatch', type: 'button', role: 'radio', 'aria-checked': String(seat.colorKey === c.key), 'aria-label': c.name,
          'data-owner': this.active().findIndex((s,j) => j !== i && s.colorKey === c.key) + 1 || undefined,
          title: this.active().some((s,j) => j !== i && s.colorKey === c.key) ? c.name + ' · Schimbă pionii între locuri' : c.name,
          onclick: () => {
            // dacă pionul e al altui loc, schimbăm între ele
            const other = this.seats.find((s, j) => j !== i && s.colorKey === c.key);
            if (other) other.colorKey = seat.colorKey;
            seat.colorKey = c.key;
            this.render();
          },
        }, el('img', { src: c.img, alt: '' })))),
        piecePicker(seat.piece, seat.colorKey, (id) => {
          seat.piece = id;
          this.render();
        }),
      );
      card.style.setProperty('--pawn', PAWN_BY_KEY[seat.colorKey].hex);
      seats.append(card);
    });
    const layoutLabel = layouts.find(([key]) => key === (this.expansion || this.layout))[1];
    const budget = distributeStartingMoney(this.count, this.money).playerMoney.toLocaleString('ro-RO');
    $('setup-summary').textContent = [layoutLabel, ...(this.rapidMode ? ['Mod rapid'] : []), this.count + ' jucători',
      this.dice === 1 ? '1 zar' : '2 zaruri', this.time ? this.time + ' min' : 'Fără limită', budget + ' ECU / jucător'].join(' · ');
    this.updateStart();
  }

  updateStart() {
    $('btn-start-game').disabled = !this.valid();
  }

  start() {
    if (!this.valid()) return;
    const config = { count: this.count, money: this.money, time: this.time, dice: this.dice, layout: this.layout, seats: this.seats.map((s) => ({ ...s })) };
    storage.saveSetup(config);
    const setup = this.active().map((s) => ({ name: s.name.trim(), colorKey: s.colorKey, ...pieceFields(s.piece), isBot: s.isBot, catalin: s.catalin, easy: s.easy }));
    this.app.startLocal(setup, this.money, this.time, this.dice, this.expansion || this.layout, !!this.rapidMode);
  }
}

/* ---------- JOC ONLINE: meniul ---------- */

export class OnlineMenuView {
  constructor(app) {
    this.app = app;
    this.color = PAWN_COLORS[0].key;
    this.mode = 'classic';   // modul pe care îl alege gazda la crearea camerei
    this.timeout = null;
    this.lastBusy = false;
    $('online-name').addEventListener('input', () => this.update());
    $('online-code').addEventListener('input', (e) => {
      e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
      this.onCodeChange(e.target.value);
      this.update();
    });
    $('btn-create-room').addEventListener('click', () => this.create());
    $('btn-join-room').addEventListener('click', () => this.join());
  }

  get controller() {
    return this.app.online;
  }

  onCodeChange(code) {
    this.controller?.peekRoom(code);
  }

  enter() {
    this.render();
    this.update();
  }

  render() {
    const ctl = this.controller;
    const taken = ctl?.takenColors ?? new Set();
    if (taken.has(this.color)) {
      this.color = PAWN_COLORS.find((c) => !taken.has(c.key))?.key ?? this.color;
    }
    const wrap = $('online-colors');
    clear(wrap);
    for (const c of PAWN_COLORS) {
      const isTaken = taken.has(c.key) && c.key !== this.color;
      wrap.append(el('button', {
        class: 'swatch', type: 'button', role: 'radio', 'aria-checked': String(c.key === this.color),
        disabled: isTaken, title: c.name,
        onclick: () => { this.color = c.key; this.render(); this.update(); },
      }, el('img', { src: c.img, alt: '', style: { opacity: isTaken ? 0.25 : 1 } })));
    }
    $('online-pieces').replaceChildren(piecePicker(this.piece, this.color, (id) => {
      this.piece = id;
      this.render();
    }));
    const modes = $('online-mode');
    clear(modes);
    const visibleModes = Object.entries(ROOM_MODES).filter(([, mode]) => {
      if (ctl?.boardLayout === 'national') return mode.layout === 'national';
      return ctl?.boardLayout !== 'marea' || mode.layout !== 'national';
    });
    if (!visibleModes.some(([key]) => key === this.mode)) this.mode = visibleModes[0][0];
    for (const [key, m] of visibleModes) {
      modes.append(el('button', {
        'aria-pressed': String(Boolean(key === this.mode)), class: `btn chip ${key === this.mode ? 'chip-on' : ''}`, type: 'button', text: m.label,
        onclick: () => { this.mode = key; this.render(); },
      }));
    }
    $('online-error').textContent = ctl?.error ?? '';
    $('online-status').textContent = ctl?.busy ? 'Se conectează…' : '';
    if (ctl?.busy && !this.lastBusy) {
      clearTimeout(this.timeout);
      this.timeout = setTimeout(() => ctl.timeoutIfBusy(), CONNECT_TIMEOUT_MS);
    }
    if (!ctl?.busy) {
      clearTimeout(this.timeout);
      this.timeout = null;
    }
    this.lastBusy = !!ctl?.busy;
    this.update();
  }

  update() {
    const name = $('online-name').value.trim();
    const code = $('online-code').value;
    const busy = !!this.controller?.busy;
    $('btn-create-room').disabled = !name || busy;
    $('btn-join-room').disabled = !name || code.length !== 4 || busy;
  }

  create() {
    sound.unlock();
    this.app.requestLandscape();
    this.error('');
    this.controller.marketEnabled = ROOM_MODES[this.mode].layout === 'national'
      && localStorage.getItem('privatizare.personalMarket') !== 'off';
    this.controller.createRoom($('online-name').value, this.color, this.mode, this.piece);
  }

  join() {
    sound.unlock();
    this.app.requestLandscape();
    this.controller.joinRoom($('online-code').value, $('online-name').value, this.color, this.piece);
  }

  error(text) {
    $('online-error').textContent = text;
  }
}

/* ---------- Camera de așteptare ---------- */

export function renderLobby(app) {
  const ctl = app.online;
  if (!ctl) return;
  const info = ctl.info;
  $('lobby-code').textContent = ctl.code ?? '----';
  $('lobby-mode').hidden = false;
  $('lobby-mode').textContent = ROOM_MODES[info?.mode ?? 'classic']?.label ?? (info?.mode ?? 'Clasic');
  $('lobby-invite').textContent = 'Spune-le prietenilor acest cod ca să intre la masă.';
  const seats = $('lobby-seats');
  clear(seats);
  for (let i = 0; i < 4; i++) {
    const p = info?.players[i];
    if (p) {
      const role = { [RoomRole.HOST]: 'Gazdă', [RoomRole.GUEST]: 'Oaspete', [RoomRole.BOT]: 'Robot' }[p.role];
      seats.append(el('div', { class: 'lobby-seat' },
        pieceIcon(p.piece, p.color),
        el('strong', { text: p.name }),
        el('small', { text: role }),
      ));
    } else {
      seats.append(el('div', { class: 'lobby-seat' }, el('div', { class: 'empty', text: 'liber' })));
    }
  }
  const host = ctl.isHost;
  $('btn-add-bot').hidden = !host;
  $('btn-start-match').hidden = !host;
  $('btn-add-bot').disabled = !info || info.players.length >= 4;
  $('btn-start-match').disabled = !info || !(info.players.length >= 2 && info.players.some((p) => p.role !== RoomRole.BOT));
  $('lobby-hint').textContent = host
    ? (info && info.players.length >= 2 ? '' : 'Sunt necesari cel puțin 2 jucători.')
    : 'Așteptăm ca gazda să pornească meciul…';
  $('lobby-error').textContent = ctl.error ?? '';
}

export function bindLobby(app) {
  $('btn-add-bot').addEventListener('click', () => app.online.addBot());
  $('btn-start-match').addEventListener('click', () => {
    sound.unlock();
    app.requestLandscape();
    app.online.startMatch();
  });
  $('btn-leave-room').addEventListener('click', () => {
    app.online.leave();
    app.show('home');
  });
}

/* ---------- Regulament ---------- */

export function initRules() {
  // regulamentul e text HTML: copiem secțiunea de regulament din pagină (fără id-uri duplicate)
  $('rules-body').replaceChildren(...$('seo-rules').cloneNode(true).childNodes);
}

