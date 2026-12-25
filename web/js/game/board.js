// Tabla de joc pe canvas: fotografia tablei, pachetele LOTO/TELEX, marcajele de proprietate,
// bancnotele jucătorului, pionii animați pas cu pas, zoom (1x–4x) și atingerile.
// Port din BoardView.kt, PawnView și CashStacks.kt. Coordonatele căsuțelor sunt fracții [0,1].

import { TILE_FRAMES } from './tileFrames.js';
import { SEASONS, seasonalBoard, drawPrint as drawScan } from './tableSurface.js';
import { loadImage } from '../ui/dom.js';
import { PAWN_BY_KEY, PIECES, PIECE_ART, TILE, applyLayout } from '../core/model.js';
import { GameRules } from '../core/rules.js';
import { calculateRent } from '../core/actions.js';

// Pașii lungi accelerează treptat, dar jucătorul poate urmări fiecare oprire.
export function walkDuration(steps) {
  const count = Math.abs(steps);
  return count * Math.max(150, 260 - count * 10);
}
const TILT_SCALE = 0.93;      // înclinarea: tabla e puțin mai mică și ridicată
const TILT_LIFT = -0.022;     // (fracție din înălțime)
const BOARD_FILTER = 'saturate(1.6) contrast(1.06) brightness(1.06)';   // tabla: verde mai viu (ctx.filter; fără efect pe browserele vechi)
const PAWN_ASPECT = 0.54;   // lățimea pionului față de înălțime (forma desenată)
const DECK_LAYERS = 12;        // câte cartonașe are teancul LOTO / TELEX
const DECK_OFFSET = 0.24;      // fracția din latura mică a cadrului pe care o ocupă decalajul teancului
const TILE_SIZE_HALF = { x: 0.034, y: 0.045 };   // elipsa de atingere pentru o căsuță
const CLUSTER = {
  1: [[0, 0, 1]],
  2: [[-0.028, 0, 0.86], [0.028, 0, 0.86]],
  3: [[-.025, 0, .74], [0, .01, .74], [.025, 0, .74]],
  4: [[-.036, 0, .68], [-.012, .012, .68], [.012, 0, .68], [.036, .012, .68]],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mod = (a, n) => ((a % n) + n) % n;

/** Interpolare liniară într-un interval de timp; se oprește dacă [alive] devine false. */
function tween(ms, onFrame, alive = () => true) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const frame = (now) => {
      if (!alive()) return resolve();
      const t = Math.min(1, Math.max(0, (now - t0) / ms));
      onFrame(t);
      if (t < 1) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}

class PawnAnim {
  constructor(id, position) {
    this.id = id;
    this.v = position;        // poziția vizuală pe traseu (fracționară, poate trece peste N)
    this.target = position;   // poziția logică din starea jocului
    this.token = 0;           // identifică mutarea curentă (o mutare nouă o oprește pe cea veche)
    this.squash = 0;          // turtire la aterizare (0..1)
    this.moving = false;
    this.arrived = false;     // pionul a ajuns pe căsuța mutării curente (banii se arată de-abia atunci)
  }
}

export class BoardView {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} o
   * @param {object} o.catalog  din loadCatalog()
   * @param {(index:number)=>void} o.onTileTap
   * @param {(kind:string)=>void} o.onDeckTap
   * @param {(busy:boolean)=>void} o.onBusyChange   true cât un pion se mută
   * @param {()=>boolean} o.dieBusy                  true cât zarul se rostogolește
   * @param {(board:BoardView)=>void} [o.onFrame]    apelat la fiecare cadru (pentru zar)
   * @param {(src:string)=>void} [o.onAsset]
   */
  constructor(canvas, o) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    // Compozitorul browserului păstrează tabla imprimată când se mișcă doar pionii.
    const paper = canvas.ownerDocument?.createElement('canvas');
    this.printCtx = paper?.getContext('2d');
    if (this.printCtx) {
      paper.className = 'board-print';
      paper.setAttribute('aria-hidden', 'true');
      canvas.before(paper);
      paper.addEventListener('contextrestored', () => { this.printState = null; this.wake(); });
      canvas.addEventListener('contextrestored', () => this.wake());
    }
    this.catalog = o.catalog;
    this.onTileTap = o.onTileTap;
    this.onDeckTap = o.onDeckTap;
    this.onBusyChange = o.onBusyChange ?? (() => {});
    this.dieBusy = o.dieBusy ?? (() => false);
    this.onFrame = o.onFrame ?? (() => {});
    this.onArrive = o.onArrive ?? (() => {});   // (playerId) pionul a ajuns pe căsuță

    this.model = {
      players: [], activePlayerId: null, landedTile: null, effectsEnabled: true,
      drawKind: null, propertyTiles: {}, stretch: true, tilt: true,
      zoomPreset: 1, zoomNonce: 0, focusIndex: null, focusPlayerId: null,
    };
    this.anims = new Map();
    this.zoom = { scale: 1, ox: 0, oy: 0 };
    this.followZoom = false;
    this.lastZoomNonce = 0;
    this.layout = { bx: 0, by: 0, bw: 1, bh: 1, cssW: 1, cssH: 1, dpr: 1 };
    this.pointers = new Map();
    this.gesture = null;
    this.dragged = false;
    this.hoverTile = null;
    this.running = true;
    this.reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    this.deckCache = new Map();

    this.boardImg = null;
    this.loadBoardImage();
    loadImage(PIECE_ART).then((img) => { this.pieceImg = img; this.wake(); });
    this.deckImgs = {
      loto: null,
      telex: null,
    };
    loadImage('img/deck_back_loto.webp').then((img) => { this.deckImgs.loto = img; this.wake(); });
    loadImage('img/deck_back_telex.webp').then((img) => { this.deckImgs.telex = img; this.wake(); });
    // înainte de orice wake(): resize() de mai jos poate programa un cadru, iar cadrul trebuie să aibă `this` legat
    this.loop = this.loop.bind(this);
    this.frame = null;
    this.awakeUntil = 0;
    this.bindPointers();
    this.resize();
    this.wake();
    window.addEventListener('resize', () => this.resize());
    // ecranul ascuns → vizibil (sau sertarul) schimbă mărimea canvas-ului fără resize pe fereastră
    if (globalThis.ResizeObserver) new ResizeObserver(() => this.wake()).observe(canvas);
  }

  destroy() {
    this.running = false;
    this.printCtx?.canvas.remove();
  }

  /** Repornește desenarea (oprită când nimic nu se mișcă) și o ține vie cel puțin [ms]. */
  wake(ms = 0) {
    this.awakeUntil = Math.max(this.awakeUntil ?? 0, performance.now() + ms);
    if (this.running && this.frame == null && this.loop) this.frame = requestAnimationFrame(this.loop);
  }

  /** Ținem bucla activă doar în timpul animațiilor Canvas sau al gesturilor. */
  needsFrames() {
    if (!this.canvas.clientWidth) return false;   // ecranul de joc nu e afișat
    const now = performance.now();
    const pulsing = this.model.drawKind != null ||
      (this.model.landedTile != null && this.model.effectsEnabled !== false);
    return now < this.awakeUntil || this.pointers.size > 0 || this.openingAt != null
      || (pulsing && !this.reducedMotion?.matches)
      || [...this.anims.values()].some((a) => a.moving || a.recallFlight != null);
  }

  /** Fotografia tablei din catalogul curent. */
  loadBoardImage() {
    const src = this.catalog.boardImage;
    loadImage(src).then((img) => {
      if (this.catalog.boardImage === src) this.boardImg = img;
      this.wake();
    });
  }

  /** Schimbă pozițiile și fotografia tablei. Pionii rămân pe căsuțele lor. */
  setLayout(name) {
    if (this.catalog.layout === name) return;
    applyLayout(this.catalog, name);
    this.boardImg = null;
    this.surface = null;
    this.wake();
    this.loadBoardImage();
    this.resize();   // raportul tablei s-a schimbat
  }

  setTheme(theme) {
    if (this.theme === theme) return;
    this.theme = theme;
    if (!SEASONS.includes(theme)) this.surface = null;
    this.wake();
  }

  /** Joc nou: pionii stau direct pe poziția de start, fără mers de la partida anterioară. */
  resetPawns() {
    for (const pawn of this.anims.values()) pawn.token++;
    this.anims.clear();
    this.lastBusy = false;
  }

  /** Model nou din starea jocului. Pionii care s-au mutat pornesc animația. */
  setModel(m) {
    const previousFocus = this.model.focusPlayerId;
    const stretchChanged = ('stretch' in m && m.stretch !== this.model.stretch)
      || ('compact' in m && m.compact !== this.model.compact);
    if (m.landedTile != null && m.landedTile !== this.model.landedTile) {
      this.highlightStart = performance.now();
    }
    Object.assign(this.model, m);
    this.wake();
    if (stretchChanged) this.resize();
    const seen = new Set();
    for (const p of this.model.players) {
      seen.add(p.id);
      let a = this.anims.get(p.id);
      if (!a) {
        a = new PawnAnim(p.id, p.position);
        this.anims.set(p.id, a);
      }
      if (a.target !== p.position) {
        if (p.id === this.model.focusPlayerId && this.zoom.scale === this.model.zoomPreset && this.zoom.scale > 1) {
          this.followZoom = true;
        }
        a.target = p.position;
        this.animateTo(a, p.position);
      }
    }
    for (const [id, pawn] of this.anims) {
      if (seen.has(id)) continue;
      pawn.token++;
      this.anims.delete(id);
      this.setMoving(pawn, false);
    }

    if (this.model.zoomNonce !== this.lastZoomNonce) {
      this.lastZoomNonce = this.model.zoomNonce;
      this.presetZoom();
    } else if (previousFocus !== this.model.focusPlayerId && this.zoom.scale === this.model.zoomPreset) {
      this.presetZoom();
    }
  }

  /* ---------- geometrie ---------- */

  resize() {
    this.wake();
    const cssW = this.canvas.clientWidth || 1;
    const cssH = this.canvas.clientHeight || 1;
    // Evită suprafețele supradimensionate pe tabletele cu densitate mare.
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5, Math.max(1, Math.sqrt(4200000 / (cssW * cssH))));
    if (this.canvas.width !== Math.round(cssW * dpr) || this.canvas.height !== Math.round(cssH * dpr)) {
      this.canvas.width = Math.round(cssW * dpr);
      this.canvas.height = Math.round(cssH * dpr);
      this.printState = null;
    }
    const aspect = this.catalog.boardAspect;
    const stretch = this.model.stretch;
    const bh = stretch === true ? cssH : Math.min(cssH, cssW / aspect);
    // Cu barele browserului vizibile, lărgim treptat tabla între 270 și 180 px
    // înălțime. Desenul și atingerea folosesc aceleași dimensiuni.
    const shortfall = Math.min(1, Math.max(0, (270 - cssH) / 90));
    const horizontalLimit = stretch === 'adaptive' ? (this.model.compact ? 1.26 + 0.24 * shortfall : 1.18) : 1;
    const bw = stretch === true ? cssW : Math.min(cssW, bh * aspect * horizontalLimit);
    const bx = (cssW - bw) / 2;
    const by = (cssH - bh) / 2;
    this.layout = { bx, by, bw, bh, cssW, cssH, dpr };
    if (this.followZoom) this.centerOnPawn();
    else this.clampZoom();
  }

  /** Transformarea (zoom ∘ înclinare) ca matrice afină: [A, E, F] cu scalare uniformă A. */
  transform() {
    const { bx, by, bw, bh } = this.layout;
    const S = this.model.tilt ? TILT_SCALE : 1;
    const lift = this.model.tilt ? TILT_LIFT * bh : 0;
    const cx = bx + bw / 2;
    const cy = by + bh / 2;
    const Z = this.zoom.scale;
    return {
      A: Z * S,
      E: Z * cx * (1 - S) + this.zoom.ox,
      F: Z * (cy * (1 - S) + lift) + this.zoom.oy,
      S,
      lift,
      cx,
      cy,
    };
  }

  /** Din fracții ale tablei în coordonate ecran (CSS px). */
  toScreen(fx, fy) {
    const { bx, by, bw, bh } = this.layout;
    const t = this.transform();
    const x = bx + fx * bw;
    const y = by + fy * bh;
    return { x: t.A * x + t.E, y: t.A * y + t.F };
  }

  /** Din coordonate ecran (CSS px) în fracții ale tablei. */
  fromScreen(px, py) {
    const { bx, by, bw, bh } = this.layout;
    const t = this.transform();
    const x = (px - t.E) / t.A;
    const y = (py - t.F) / t.A;
    return { fx: (x - bx) / bw, fy: (y - by) / bh };
  }

  /* ---------- zoom ---------- */

  clampZoom() {
    const { cssW, cssH } = this.layout;
    const z = this.zoom;
    z.scale = Math.min(4, Math.max(1, z.scale));
    z.ox = Math.min(0, Math.max(cssW * (1 - z.scale), z.ox));
    z.oy = Math.min(0, Math.max(cssH * (1 - z.scale), z.oy));
  }

  presetZoom() {
    this.zoom = { scale: this.model.zoomPreset, ox: 0, oy: 0 };
    this.followZoom = this.zoom.scale > 1;
    if (this.followZoom) this.centerOnPawn();
  }

  centerOnPawn() {
    const pawn = this.anims.get(this.model.focusPlayerId);
    const idx = this.model.focusIndex;
    const point = pawn ? this.pawnPoint(pawn)
      : idx === GameRules.START_POSITION ? this.catalog.startMarker : this.catalog.positions[idx];
    if (!point) return this.clampZoom();
    const { cssW, cssH } = this.layout;
    this.zoom.ox = this.zoom.oy = 0;
    const { x, y } = this.toScreen(...point);
    this.zoom.ox = cssW / 2 - x;
    this.zoom.oy = cssH / 2 - y;
    this.clampZoom();
  }

  /* ---------- atingeri ---------- */

  bindPointers() {
    const c = this.canvas;
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointerleave', 'pointercancel', 'wheel']) {
      c.addEventListener(type, () => this.wake(250), { passive: true });
    }
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture?.(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now() });
      this.dragged = false;
      if (this.pointers.size === 2) this.startPinch();
    });
    c.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) {
        if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
          const rect = c.getBoundingClientRect();
          const i = this.tileAt(e.clientX - rect.left, e.clientY - rect.top);
          this.hoverTile = i >= 0 && this.catalog.board[i]?.type === TILE.PROPERTY ? i : null;
        }
        return;
      }
      this.hoverTile = null;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (Math.hypot(e.clientX - p.sx, e.clientY - p.sy) > 8) this.dragged = true;
      if (this.pointers.size === 1 && this.zoom.scale > 1 && this.dragged) {
        this.followZoom = false;  // Explorare liberă până la următoarea mutare a pionului.
        this.zoom.ox += dx;
        this.zoom.oy += dy;
        this.clampZoom();
      } else if (this.pointers.size === 2 && this.gesture) {
        this.followZoom = false;
        const [a, b] = [...this.pointers.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const { anchorX, anchorY, left, top, scale, dist: startDist } = this.gesture;
        const newScale = Math.min(4, Math.max(1, scale * dist / startDist));
        this.zoom.ox = (a.x + b.x) / 2 - left - anchorX * newScale;
        this.zoom.oy = (a.y + b.y) / 2 - top - anchorY * newScale;
        this.zoom.scale = newScale;
        this.clampZoom();
        this.dragged = true;
      }
    });
    const end = (e) => {
      const p = this.pointers.get(e.pointerId);
      this.pointers.delete(e.pointerId);
      if (this.pointers.size < 2) this.gesture = null;
      if (!p || this.pointers.size > 0 || this.dragged) return;
      if (performance.now() - p.t > 700) return;
      this.hitTest(e.clientX - this.canvas.getBoundingClientRect().left, e.clientY - this.canvas.getBoundingClientRect().top);
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointerleave', () => { this.hoverTile = null; });
    c.addEventListener('pointercancel', (e) => {
      this.pointers.delete(e.pointerId);
      this.gesture = null;
    });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.followZoom = false;
      const f = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const scale = Math.min(4, Math.max(1, this.zoom.scale * f));
      const k = scale / this.zoom.scale;
      const rect = c.getBoundingClientRect();
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      this.zoom.ox = cx - (cx - this.zoom.ox) * k;
      this.zoom.oy = cy - (cy - this.zoom.oy) * k;
      this.zoom.scale = scale;
      this.clampZoom();
    }, { passive: false });
  }

  startPinch() {
    const [a, b] = [...this.pointers.values()];
    // Coordonatele pointerelor sunt în fereastră, deplasarea este locală canvasului.
    const { left, top } = this.canvas.getBoundingClientRect();
    const { scale, ox, oy } = this.zoom;
    this.gesture = {
      dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, scale, left, top,
      anchorX: ((a.x + b.x) / 2 - left - ox) / scale,
      anchorY: ((a.y + b.y) / 2 - top - oy) / scale,
    };
    this.dragged = true;
  }

  hitTest(px, py) {
    const { fx, fy } = this.fromScreen(px, py);
    // Pachetele au prioritate: un tap pe pachet cere tragerea
    for (const kind of ['loto', 'telex']) {
      const d = this.catalog.decks[kind];
      if (d && fx >= d.x && fx <= d.x + d.w && fy >= d.y && fy <= d.y + d.h) {
        if (this.model.drawKind === kind) this.onDeckTap(kind);
        return;
      }
    }
    const best = this.tileAt(px, py);
    if (best >= 0) {
      if (this.catalog.board[best]?.type === TILE.PROPERTY && this.hoverTile !== best) {
        this.hoverTile = best;
        clearTimeout(this.rentTimer);
        this.rentTimer = setTimeout(() => { this.hoverTile = null; this.wake(); }, 5000);
      } else if (this.catalog.board[best]?.type === TILE.PROPERTY) {
        // Un al doilea click deschide fișa completă a acțiunii.
        this.hoverTile = null;
        this.onTileTap(best);
      } else this.onTileTap(best);
    }
  }

  tileAt(px, py) {
    const { fx, fy } = this.fromScreen(px, py);
    let best = -1;
    let bestDist = 1;
    this.catalog.positions.forEach(([x, y], i) => {
      const dx = (x - fx) / TILE_SIZE_HALF.x;
      const dy = (y - fy) / TILE_SIZE_HALF.y;
      const d = dx * dx + dy * dy;
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    return best;
  }

  /* ---------- animația pionilor ---------- */

  async animateTo(a, target) {
    const token = ++a.token;
    a.arrived = false;
    this.highlightStart = performance.now();
    this.setMoving(a, true);
    try {
      a.squash = 0;
      a.recallFlight = null;
      // Lasă setModel să termine și atunci când animațiile sunt reduse.
      await Promise.resolve();
      if (token !== a.token || !this.running) return;
      const t0 = performance.now();
      while (this.dieBusy() && performance.now() - t0 < 5000) {
        await sleep(20);
        if (token !== a.token) return;
      }
      const N = this.catalog.positions.length;
      const start = Math.round(a.v);
      const forward = mod(target - start, N);
      const backward = mod(start - target, N);
      if (this.reducedMotion?.matches) {
        a.v = target;
      } else if (target < 0) {
        // RECHEMAT URGENT (START_POSITION): pionul merge pas cu pas, pe drumul zarului, până la
        // căsuța RECHEMAT (adversarii o văd), apoi e teleportat la marcajul START. Fără bonus.
        if (start !== target) {
          const rechemat = this.catalog.board.findIndex((t) => t.type === TILE.RECHEMAT);
          const toRechemat = mod(rechemat - start, N);
          if (!(await this.walk(a, toRechemat, token))) return;
          if (localStorage.getItem('privatizare.effects') !== 'off') {
            await tween(600, (t) => { a.recallFlight = t; }, () => token === a.token && this.running);
            if (token !== a.token || !this.running) return;
          }
          a.recallFlight = null;
          a.v = target;
        }
      } else if (forward >= 1 && forward <= 12) {
        if (!(await this.walk(a, forward, token))) return;
      } else if (backward >= 1 && backward <= 6) {
        if (!(await this.walk(a, -backward, token))) return;
      } else {
        a.v = target;   // salt de rezervă, dacă distanța nu e plauzibilă pentru un zar
      }
      if (token !== a.token) return;
      a.v = target;
      a.arrived = true;
      this.onArrive(a.id);
      if (!this.reducedMotion?.matches) {
        await tween(145, (t) => {
          a.squash = Math.sin(t * Math.PI * 2) * (1 - t);
        }, () => token === a.token && this.running);
        if (token === a.token) a.squash = 0;
      }
    } finally {
      if (token === a.token) this.setMoving(a, false);
    }
  }

  async walk(a, steps, token) {
    // Înapoi peste prima căsuță trecem pe ultima, nu pe marcajul separat START (-1).
    const from = a.v >= 0 && a.v + steps < 0 ? a.v + this.catalog.positions.length : a.v;
    const count = Math.abs(steps);
    if (!count || token !== a.token) return token === a.token;
    let announced = 0;
    this.onStep?.();
    await tween(walkDuration(count), (t) => {
      const progress = t * count;
      const currentStep = Math.min(count - 1, Math.floor(progress));
      if (currentStep > announced) {
        announced = currentStep;
        this.onStep?.();
      }
      // Încetinire scurtă la contactul cu tabla, fără pauze între pași.
      const fraction = progress - currentStep;
      const eased = fraction - Math.sin(2 * Math.PI * fraction) * 0.045;
      a.v = from + Math.sign(steps) * (currentStep + eased);
    }, () => token === a.token && this.running);
    return token === a.token && this.running;
  }

  setMoving(a, flag) {
    if (a.moving === flag) return;
    a.moving = flag;
    if (flag) this.wake();
    const any = [...this.anims.values()].some((x) => x.moving);
    if (this.lastBusy !== any) {
      this.lastBusy = any;
      this.onBusyChange(any);
    }
  }

  /* ---------- desenare ---------- */

  loop() {
    this.frame = null;
    if (!this.running) return;
    this.draw();
    this.onFrame(this);
    if (this.needsFrames()) this.wake();
  }

  draw() {
    if (this.canvas.clientWidth &&
        (this.canvas.clientWidth !== this.layout.cssW || this.canvas.clientHeight !== this.layout.cssH)) {
      this.resize();
    }
    if (this.followZoom && !this.pointers.size) this.centerOnPawn();
    const { ctx, layout } = this;
    const { dpr, cssW, cssH } = layout;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const t = this.transform();
    ctx.setTransform(dpr * t.A, 0, 0, dpr * t.A, dpr * t.E, dpr * t.F);
    const { bx, by, bw, bh } = layout;

    const animatedDeck = !!this.model.drawKind;
    if (this.printCtx) {
      const state = [layout, t.A, t.E, t.F, this.boardImg, this.theme, this.deckImgs.loto, this.deckImgs.telex, animatedDeck];
      if (!this.printState || state.some((v, i) => v !== this.printState[i])) {
        const paper = this.printCtx;
        if (paper.canvas.width !== this.canvas.width || paper.canvas.height !== this.canvas.height) {
          paper.canvas.width = this.canvas.width;
          paper.canvas.height = this.canvas.height;
        }
        paper.setTransform(1, 0, 0, 1, 0, 0);
        paper.clearRect(0, 0, paper.canvas.width, paper.canvas.height);
        paper.setTransform(dpr * t.A, 0, 0, dpr * t.A, dpr * t.E, dpr * t.F);
        this.drawPrint(paper);
        if (!animatedDeck) this.drawDecks(paper, bx, by, bw, bh);
        this.printState = state;
      }
    } else {
      this.drawPrint(ctx);
    }
    if (animatedDeck || !this.printCtx) this.drawDecks(ctx, bx, by, bw, bh);
    this.drawSpecialDecorations(ctx, bx, by, bw, bh);
    this.drawMarkers(ctx, bx, by, bw, bh);
    this.drawMarketPrices(ctx, bx, by, bw, bh);
    this.drawHighlight(ctx, bx, by, bw, bh);
    this.drawPawns(ctx, bx, by, bw, bh);
    this.drawRentTooltip(ctx, dpr, cssW, cssH);
  }

  drawPrint(ctx) {
    const { bx, by, bw, bh, dpr } = this.layout;
    if (this.boardImg && SEASONS.includes(this.theme)) {
      if (this.surface?.source !== this.boardImg) {
        this.surface = { source: this.boardImg, canvas: seasonalBoard(this.boardImg, this.catalog.layout) };
      }
      ctx.drawImage(this.surface.canvas, bx, by, bw, bh);
    } else if (this.boardImg && ['marea', 'national'].includes(this.catalog.layout)) {
      // Scanul 4K se prelevează direct, inclusiv la zoom, cu paleta originală.
      ctx.save();
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(this.boardImg, bx, by, bw, bh);
      ctx.restore();
    } else if (this.boardImg) {
      // pânza tablei: culori mai vii, verdele mai natural (fără să se schimbe desenul)
      // Filtrul și umbra se calculează o singură dată, nu la fiecare cadru.
      const margin = 32;
      const scale = Math.min(dpr, 2);
      const width = Math.ceil((bw + margin * 2) * scale);
      const height = Math.ceil((bh + margin * 2) * scale);
      let cache = this.boardCache;
      if (!cache || cache.image !== this.boardImg || cache.width !== width || cache.height !== height || cache.bw !== bw || cache.bh !== bh) {
        const surface = document.createElement('canvas');
        surface.width = width;
        surface.height = height;
        const c = surface.getContext('2d');
        c.scale(scale, scale);
        c.filter = BOARD_FILTER;
        c.shadowColor = 'rgba(0,0,0,.6)';
        c.shadowBlur = 18;
        c.shadowOffsetY = 7;
        drawScan(c, this.boardImg, this.catalog.layout, margin, margin, bw, bh);
        cache = this.boardCache = { image: this.boardImg, width, height, bw, bh, surface };
      }
      ctx.drawImage(cache.surface, bx - margin, by - margin, width / scale, height / scale);
    } else {
      ctx.fillStyle = '#2d4d32';
      ctx.fillRect(bx, by, bw, bh);
    }
  }

  drawMarketPrices(ctx, bx, by, bw, bh) {
    if (!this.model.marketPrices) return;
    ctx.save();
    ctx.translate(bx, by);
    ctx.scale(bw / 1280, bh / 876);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 24px Arial';
    this.model.marketPrices.forEach((price, index) => {
      if (price == null) return;
      const [x, y] = this.catalog.positions[index];
      ctx.save();
      ctx.translate(x * 1280, y * 876);
      const angle = index >= 35 ? 49 : index >= 30 ? 90 : index >= 11 && index <= 16 ? -90 : 0;
      ctx.rotate(angle * Math.PI / 180);
      ctx.fillStyle = '#efede9';
      ctx.fillRect(-24, -13, 48, 26);
      ctx.fillStyle = '#11100f';
      ctx.fillText(String(price), 0, 1, 46);
      ctx.restore();
    });
    ctx.restore();
  }

  drawSpecialDecorations(ctx, bx, by, bw, bh) {
    if (localStorage.getItem('privatizare.effects') === 'off') return;
    const pos = (type) => {
      const i = this.catalog.board.findIndex((tile) => tile.type === type);
      return this.catalog.positions[i];
    };
    const casa = pos(TILE.CASA);
    if (casa) {
      ctx.save();
      ctx.translate(bx + bw * casa[0], by + bh * (casa[1] - .049));
      ctx.scale(bh * .021, bh * .021);
      ctx.beginPath();
      ctx.arc(0, 0, 1, -.33, 1.5 * Math.PI);
      ctx.bezierCurveTo(-.64, -.21, .03, .37, Math.cos(.33), -Math.sin(.33));
      const gold = ctx.createLinearGradient(-1, -1, 0, 1);
      gold.addColorStop(0, '#fff5ce');
      gold.addColorStop(1, '#e8992c');
      ctx.fillStyle = gold;
      ctx.shadowColor = '#1f1523';
      ctx.shadowBlur = 3;
      ctx.fill();
      ctx.fillStyle = '#fff5ce';
      for (const [x, y, r] of [[.56, -.85, .13], [1.32, -.4, .08], [-1.4, .26, .12]]) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    const recall = pos(TILE.RECHEMAT);
    if (recall) drawSpeedBird(ctx, bx + bw * recall[0], by + bh * (recall[1] - .048), bh * .05, 0);
  }

  drawRentTooltip(ctx, dpr, cssW, cssH) {
    const index = this.hoverTile;
    const tile = this.catalog.board[index];
    const pos = this.catalog.positions[index];
    if (!tile || tile.type !== TILE.PROPERTY || !pos) return;
    const prop = this.catalog.actions[tile.propertyId];
    if (!prop) return;
    const owner = this.model.players.find((p) => Object.prototype.hasOwnProperty.call(p.ownedProperties, prop.id));
    const text = owner
      ? `Chirie actuală: ${calculateRent(prop, owner.ownedProperties[prop.id]).toLocaleString('ro-RO')} ECU`
      : 'Proprietate liberă · fără chirie';
    const point = this.toScreen(pos[0], pos[1]);
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = 'bold 14px sans-serif';
    const w = Math.min(cssW - 12, Math.max(170, ctx.measureText(text).width + 24));
    const h = 38;
    const x = Math.max(6, Math.min(cssW - w - 6, point.x - w / 2));
    const y = point.y < 65 ? point.y + 30 : point.y - 65;
    ctx.fillStyle = 'rgba(25, 25, 22, .94)';
    ctx.strokeStyle = '#f4d360';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x, Math.max(6, Math.min(cssH-h-6, y)), w, h, 8);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, Math.max(6, Math.min(cssH-h-6, y)) + h / 2, w - 12);
    ctx.restore();
  }

  drawDecks(ctx, bx, by, bw, bh) {
    const now = performance.now();
    for (const kind of ['loto', 'telex']) {
      const r = this.catalog.decks[kind];
      const img = this.deckImgs[kind];
      if (!r || !img) continue;
      const active = this.model.drawKind === kind;
      const pulse = active && !this.reducedMotion?.matches ? 1 + 0.07 * (0.5 - 0.5 * Math.cos((2 * Math.PI * (now % 1200)) / 1200)) : 1;
      const W = bw * r.w;
      const H = bh * r.h;
      const X = bx + bw * r.x;
      const Y = by + bh * r.y;
      ctx.save();
      ctx.translate(X + W / 2, Y + H / 2);
      ctx.scale(pulse, pulse);
      ctx.translate(-W / 2, -H / 2);
      // Umbrele și muchiile teancului sunt statice. Refacem doar la altă scară sau altă imagine.
      const scale = Math.min(2.5, Math.ceil(this.layout.dpr * this.zoom.scale));
      let stack = this.deckCache.get(kind);
      if (!stack || stack.W !== W || stack.H !== H || stack.img !== img || stack.scale !== scale) {
        stack = paintDeck(img, W, H, scale);
        this.deckCache.set(kind, stack);
      }
      const { canvas, pad } = stack;
      ctx.drawImage(canvas, -pad, -pad, canvas.width / scale, canvas.height / scale);
      if (active) {
        ctx.lineWidth = Math.max(2, bh * .004);
        ctx.strokeStyle = '#ffdb69';
        ctx.strokeRect(0, 0, W, H);
        const label = 'TRAGE';
        const fs = Math.max(12, bh * 0.034);
        ctx.font = `900 ${fs}px system-ui, sans-serif`;
        const tw = ctx.measureText(label).width + fs;
        const th = fs * 1.6;
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        roundRect(ctx, W / 2 - tw / 2, H / 2 - th / 2, tw, th, fs * 0.4);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, W / 2, H / 2 + 1);
      }
      ctx.restore();
    }
  }

  /** Aceeași margine interioară pentru pulsație și pentru culoarea proprietarului. */
  traceTile(ctx, frame, bx, by, bw, bh) {
    const { x, y, w, h, polygon } = frame;
    ctx.beginPath();
    if (polygon) {
      ctx.moveTo(bx + bw * polygon[0], by + bh * polygon[1]);
      for (let i = 2; i < polygon.length; i += 2) {
        ctx.lineTo(bx + bw * polygon[i], by + bh * polygon[i + 1]);
      }
    } else {
      ctx.ellipse(bx + bw * x, by + bh * y, bw * w / 2, bh * h / 2, 0, 0, Math.PI * 2);
    }
    ctx.closePath();
  }

  landingTarget() {
    // Previzualizarea zarului poate fi anulată printr-o nouă aruncare.
    if (this.model.landedTile != null) return this.model.landedTile;
    const pawn = this.anims.get(this.model.activePlayerId);
    if (!pawn?.moving || pawn.arrived || pawn.recallFlight != null) return null;
    return pawn.target >= 0 ? pawn.target : this.catalog.board.findIndex(t => t.type === TILE.RECHEMAT);
  }

  drawHighlight(ctx, bx, by, bw, bh) {
    const target = this.landingTarget();
    const frame = TILE_FRAMES[this.catalog.layout]?.[target];
    if (!frame) return;
    const elapsed = performance.now() - this.highlightStart;
    const pulse = this.reducedMotion?.matches || !this.model.effectsEnabled
      ? .7 : .5 + .5 * Math.cos(elapsed * 2 * Math.PI / 570);
    const rim = Math.max(2, Math.min(bw * .0045, bh * .007));
    const cx = bx + bw * frame.x, cy = by + bh * frame.y;
    const w = bw * frame.w, h = bh * frame.h;
    ctx.save();
    // Excludem interiorul inclusiv din strălucire, ca să nu atingem cifrele.
    this.traceTile(ctx, frame, bx, by, bw, bh);
    const pad = 6 * rim;
    ctx.rect(cx - w / 2 - pad, cy - h / 2 - pad, w + 2 * pad, h + 2 * pad);
    ctx.clip('evenodd');
    // Centrul benzii luminoase cade pe linia portocalie a scanului.
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1 + rim / w, 1 + rim / h);
    ctx.translate(-cx, -cy);
    this.traceTile(ctx, frame, bx, by, bw, bh);
    ctx.restore();
    ctx.lineJoin = 'round';
    ctx.shadowColor = '#ff8000';
    ctx.shadowBlur = rim * (1.2 + 2.2 * pulse) * this.layout.dpr;
    ctx.lineWidth = rim * (1 + .85 * pulse);
    ctx.strokeStyle = '#ff7900';
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.lineWidth = rim * (.24 + .44 * pulse);
    ctx.strokeStyle = `rgba(255,244,165,${.38 + .62 * pulse})`;
    ctx.stroke();
    ctx.restore();
  }

  /** Colorează numai interiorul. Nici textul anexelor nu poate acoperi rama tipărită. */
  drawMarkers(ctx, bx, by, bw, bh) {
    const frames = TILE_FRAMES[this.catalog.layout];
    for (const p of this.model.players) {
      const color = PAWN_BY_KEY[p.color]?.hex ?? '#888';
      for (const propId of Object.keys(p.ownedProperties)) {
        const frame = frames?.[this.model.propertyTiles[propId]];
        if (!frame) continue;
        const w = bw * frame.w, h = bh * frame.h;
        const cx = bx + bw * frame.x, cy = by + bh * frame.y;
        ctx.save();
        this.traceTile(ctx, frame, bx, by, bw, bh);
        ctx.clip();
        const enamel = ctx.createLinearGradient(cx, cy - h / 2, cx, cy + h / 2);
        enamel.addColorStop(0, shade(color, .27));
        enamel.addColorStop(.28, color);
        enamel.addColorStop(1, shade(color, -.32));
        ctx.fillStyle = enamel;
        ctx.fillRect(cx - w / 2 - 1, cy - h / 2 - 1, w + 2, h + 2);
        const label = `${p.ownedProperties[propId]}/${this.catalog.actions[propId]?.annexes?.length ?? 0}`;
        ctx.font = '900 100px system-ui, sans-serif';
        const unit = ctx.measureText(label).width / 100;
        const fs = Math.min(h * .55, (w * .8) / unit, bh * .035);
        ctx.font = `900 ${fs}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = Math.max(1, fs * .15);
        ctx.strokeStyle = 'rgba(0,0,0,0.65)';
        ctx.strokeText(label, cx, cy);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, cx, cy);
        ctx.restore();
      }
    }
  }

  // Folosim același punct pentru desen și cameră, inclusiv pe drumul spre START.
  // Saltul vertical la fiecare pas rămâne doar pe pion.
  pawnPoint({ v, recallFlight }) {
    const { positions, startMarker } = this.catalog;
    if (recallFlight != null) {
      const origin = positions[this.catalog.board.findIndex(tile => tile.type === TILE.RECHEMAT)];
      if (origin && startMarker) {
        const t = recallFlight;
        return [
          origin[0] + (startMarker[0] - origin[0]) * t,
          origin[1] + (startMarker[1] - origin[1]) * t - Math.sin(t * Math.PI) * .07,
        ];
      }
    }
    const base = Math.floor(v);
    const from = v < 0 ? startMarker : positions[mod(base, positions.length)];
    const to = positions[v < 0 ? 0 : mod(base + 1, positions.length)];
    const t = v < 0 ? Math.max(0, v + 1) : v - base;
    return [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
  }

  drawPawns(ctx, bx, by, bw, bh) {
    const players = this.model.players;
    const byTile = new Map();
    for (const p of players) {
      const arr = byTile.get(p.position) ?? [];
      arr.push(p);
      byTile.set(p.position, arr);
    }

    for (const [playerIndex, p] of players.entries()) {
      const entry = this.openingAt == null ? 1 :
        Math.min(1, Math.max(0, (performance.now() - this.openingAt - 100 - playerIndex * 95) / 315));
      if (!entry) continue;
      const a = this.anims.get(p.id);
      if (!a) continue;
      const mates = byTile.get(p.position) ?? [p];
      const idx = Math.max(0, mates.findIndex((m) => m.id === p.id));
      const slots = CLUSTER[Math.min(4, mates.length)] ?? CLUSTER[1];
      const [dx, dy, sizeScale] = slots[Math.min(idx, slots.length - 1)];

      const [fx0, fy0] = this.pawnPoint(a);
      const flight = a.v - Math.floor(a.v);
      const hop = a.recallFlight == null ? 4 * flight * (1 - flight) : 0;
      // Săgeata START are loc pentru toate cele patru figurine una lângă alta.
      const spacing = p.position === -1 && mates.length > 2 ? 1.33 : 1;
      const anchorX = bx + bw * (fx0 + dx * spacing);
      // Pe latura de sus, păstrăm capul pionului sub bara de scor.
      const anchorY = by + bh * (Math.max(.126, fy0 + .008) + dy);

      const tileH = bh * 0.045 * sizeScale;
      const pawnH = tileH * Math.min(2.36, 1.8 + 5 * Math.max(0, fy0 - .1));
      const piece = this.pieceImg && p.piece && PIECES.find(item => item.id === p.piece);
      const pawnW = pawnH * (piece ? .81 : PAWN_ASPECT);
      const elevation = hop + (1 - entry) ** 2;
      ctx.save();
      ctx.translate(anchorX, anchorY);
      ctx.globalAlpha = entry;
      // Umbra de contact rămâne pe masă când piesa se ridică.
      ctx.save();
      ctx.translate(pawnW * (.1 + .26 * elevation), pawnW * (.045 + .12 * elevation));
      ctx.scale(pawnW * (.81 + .19 * elevation), pawnW * (.24 + .13 * elevation));
      const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      shadow.addColorStop(0, 'rgba(0, 8, 12, .8)');
      shadow.addColorStop(.55, 'rgba(0, 8, 12, .42)');
      shadow.addColorStop(1, 'rgba(0, 8, 12, 0)');
      ctx.globalAlpha *= 1 - .5 * elevation;
      ctx.fillStyle = shadow;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();

      if (a.recallFlight != null) {
        drawSpeedBird(ctx, -pawnW * 1.1, -pawnH * .45, pawnH * .7, performance.now());
      }

      ctx.translate(0, -pawnH * (.27 * hop + .65 * (1 - entry) ** 2));
      ctx.rotate(.075 * Math.sin(2 * Math.PI * flight));
      ctx.scale(1 + .045 * a.squash, 1 - .065 * a.squash);
      const color = PAWN_BY_KEY[p.color]?.hex ?? '#888888';
      const maxName = mates.length > 1 ? bw * (mates.length === 2 ? .05 : .021 * spacing) : pawnH;
      if (piece) drawFigurine(ctx, this.pieceImg, piece.rect, pawnW, pawnH, color, p.name, maxName);
      else drawPawnShape(ctx, pawnW, pawnH, color, p.name, maxName);
      ctx.restore();
    }
  }
}

// Pachetul și umbra sunt randate o dată pentru fiecare dimensiune.
function paintDeck(img, W, H, scale) {
  const offset = Math.min(W, H) * DECK_OFFSET;
  const pad = Math.ceil(offset + H * .38);
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil((W + pad * 2) * scale);
  canvas.height = Math.ceil((H + pad * 2) * scale);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, pad * scale, pad * scale);
  ctx.save();
  ctx.shadowColor = 'rgba(0, 8, 12, .68)';
  ctx.shadowBlur = H * .18 * scale;
  ctx.shadowOffsetX = H * .09 * scale;
  ctx.shadowOffsetY = H * .11 * scale;
  ctx.fillStyle = '#322622';
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(offset, -offset);
  ctx.lineTo(W + offset, -offset);
  ctx.lineTo(W + offset, H - offset);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  // Hârtia muchiilor e luminată de sus și mai întunecată în dreapta.
  const step = offset / DECK_LAYERS;
  for (let i = DECK_LAYERS; i > 0; i--) {
    const x = step * i;
    ctx.fillStyle = '#ddcdb6';
    ctx.fillRect(x, -x, W, step + 1);
    ctx.fillStyle = '#a18c77';
    ctx.fillRect(W + x - step - 1, -x, step + 1, H);
    ctx.lineWidth = Math.max(.5, step * .38);
    ctx.strokeStyle = 'rgba(42,25,24,.63)';
    ctx.beginPath();
    ctx.moveTo(x, -x);
    ctx.lineTo(W + x, -x);
    ctx.lineTo(W + x, H - x);
    ctx.stroke();
  }
  ctx.drawImage(img, 0, 0, W, H);
  const gloss = ctx.createLinearGradient(0, 0, W, H);
  gloss.addColorStop(0, 'rgba(255,255,255,.32)');
  gloss.addColorStop(.48, 'rgba(255,255,255,0)');
  gloss.addColorStop(1, 'rgba(0,0,0,.2)');
  ctx.fillStyle = gloss;
  ctx.fillRect(0, 0, W, H);
  ctx.lineWidth = Math.max(.75, H * .008);
  ctx.strokeStyle = 'rgba(42,25,24,.7)';
  ctx.strokeRect(0, 0, W, H);
  return { canvas, pad, W, H, scale, img };
}

function drawSpeedBird(ctx, x, y, size, now) {
  // Rândunică în zbor. Aripile bat doar la întoarcerea spre START.
  const beat = now ? Math.sin(now / 46) : .6;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size, size);
  ctx.rotate(now ? -.48 : -.08);
  const feathers = ctx.createLinearGradient(-.2, -.65, .05, .26);
  feathers.addColorStop(0, '#162235');
  feathers.addColorStop(.52, '#457596');
  feathers.addColorStop(.8, '#10213b');
  feathers.addColorStop(1, '#e6d0b1');
  const wing = (dy, length) => {
    ctx.beginPath();
    ctx.moveTo(-.24, 0);
    ctx.quadraticCurveTo(-.12, dy * .83, length, dy);
    ctx.quadraticCurveTo(.26, dy * .51, .27, 0);
    ctx.fillStyle = feathers;
    ctx.fill();
  };
  wing(-.3 + beat * .33, .85);
  ctx.beginPath();
  ctx.moveTo(-.76, 0);
  ctx.lineTo(-.55, -.08);
  ctx.bezierCurveTo(-.39, -.34, -.1, -.06, .35, -.04);
  ctx.lineTo(.95, -.29);
  ctx.lineTo(.55, 0);
  ctx.lineTo(.93, .26);
  ctx.lineTo(.34, .06);
  ctx.quadraticCurveTo(-.2, .28, -.49, .04);
  ctx.fillStyle = feathers;
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-.44, .04);
  ctx.quadraticCurveTo(-.04, .26, .3, .06);
  ctx.quadraticCurveTo(-.2, -.03, -.44, .04);
  ctx.fillStyle = '#fff1cb';
  ctx.fill();
  ctx.beginPath();
  ctx.arc(-.43, -.076, .028, 0, 2 * Math.PI);
  ctx.fill();
  wing(-.3 - beat * .61, .57);
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Pionul desenat simetric, cu baza în (0,0) și vârful la -H. Nu depinde de fotografii, deci nu se strâmbă. */
function drawFigurine(ctx, image, rect, W, H, color, name, maxName) {
  const [, , sw, sh] = rect;
  const scale = Math.min(W / sw, H * .9 / sh);
  const base = ctx.createLinearGradient(-W * .5, 0, W * .5, 0);
  base.addColorStop(0, shade(color, -.48));
  base.addColorStop(.24, shade(color, .28));
  base.addColorStop(.72, color);
  base.addColorStop(1, shade(color, -.56));
  ctx.beginPath();
  ctx.ellipse(0, -.024 * H, W * .46, .14 * H, 0, 0, Math.PI * 2);
  ctx.fillStyle = base;
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(0, -.092 * H, W * .46, .106 * H, 0, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.strokeStyle = '#ffdb91';
  ctx.lineWidth = Math.max(.8, H * .016);
  ctx.fill();
  ctx.stroke();
  ctx.drawImage(image, ...rect, -sw * scale / 2, -sh * scale - H * .065, sw * scale, sh * scale);
  drawName(ctx, name, H, -.007 * H, Math.min(maxName, W * .93));
}

function drawName(ctx, name, H, y, maxWidth) {
  if (!name) return;
  ctx.font = `bold ${Math.max(9, H * .136)}px "Segoe UI", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, H * .035);
  ctx.strokeStyle = 'rgba(12,9,10,.89)';
  ctx.strokeText(name, 0, y, maxWidth);
  ctx.fillStyle = '#fff';
  ctx.fillText(name, 0, y, maxWidth);
}

function drawPawnShape(ctx, W, H, hex, name, maxName) {
  // Corp strunjit, cu aceeași lumină din stânga sus pe talpă, guler și cap.
  const dark = shade(hex, -.64);
  const body = ctx.createLinearGradient(-W * .5, 0, W * .5, 0);
  for (const [stop, amount] of [[0, -.45], [.22, .18], [.32, .55], [.45, .05], [.67, -.18], [.9, -.6], [1, .2]]) {
    body.addColorStop(stop, shade(hex, amount));
  }
  const ellipse = (x, y, rx, ry, fill) => {
    ctx.beginPath();
    ctx.ellipse(x * W, y * H, rx * W, ry * H, 0, 0, 2 * Math.PI);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  ellipse(0, -.041, .5, .091, dark);
  ellipse(0, -.067, .5, .087, body);
  ellipse(0, -.094, .465, .073, shade(hex, -.35));
  ctx.beginPath();
  ctx.moveTo(-.45 * W, -.115 * H);
  ctx.bezierCurveTo(-.43 * W, -.26 * H, -.155 * W, -.35 * H, -.155 * W, -.69 * H);
  ctx.lineTo(.155 * W, -.69 * H);
  ctx.bezierCurveTo(.155 * W, -.35 * H, .43 * W, -.26 * H, .45 * W, -.115 * H);
  ctx.bezierCurveTo(.4 * W, -.031 * H, -.4 * W, -.031 * H, -.45 * W, -.115 * H);
  ctx.fillStyle = body;
  ctx.fill();
  ctx.lineWidth = Math.max(.55, H * .008);
  ctx.strokeStyle = dark;
  ctx.stroke();
  ellipse(0, -.605, .23, .046, dark);
  ellipse(0, -.622, .23, .044, body);
  const r = .326 * W;
  const y = r - H;
  const sphere = ctx.createRadialGradient(-r * .35, y - r * .46, 0, 0, y, r);
  sphere.addColorStop(0, '#fff');
  sphere.addColorStop(.16, shade(hex, .49));
  sphere.addColorStop(.46, hex);
  sphere.addColorStop(.89, dark);
  sphere.addColorStop(1, shade(hex, -.13));
  ctx.beginPath();
  ctx.arc(0, y, r, 0, 2 * Math.PI);
  ctx.fillStyle = sphere;
  ctx.fill();
  ctx.stroke();

  drawName(ctx, name, H, -.235 * H, Math.min(maxName, Math.max(32, W * 1.08)));
}

/** Culoarea amestecată cu alb (amount > 0) sau cu negru (amount < 0). */
function shade(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c) => (amount >= 0 ? c + (255 - c) * amount : c * (1 + amount));
  const r = Math.round(mix((n >> 16) & 255));
  const g = Math.round(mix((n >> 8) & 255));
  const b = Math.round(mix(n & 255));
  return `rgb(${r},${g},${b})`;
}
