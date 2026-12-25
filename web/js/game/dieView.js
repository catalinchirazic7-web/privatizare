import { el } from '../ui/dom.js';

export const ROLL_ANIM_MS = 420;
const DIE_PIPS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

// Unghiurile fețelor cubului. Perechile opuse însumează 7.
const DIE_ANGLES = [null, [0, 0], [0, 90], [90, 0], [-90, 0], [0, -90], [0, 180]];

export class DieView {
  constructor(root, badge, { faceOn = false } = {}) {
    this.faceOn = faceOn;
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
    // La stabilirea ordinii doar fața cu rezultatul trebuie să rămână vizibilă.
    const tilt = this.faceOn ? '' : 'rotateX(-12deg) rotateY(-16deg) ';
    return `${tilt}rotateY(${spin - y}deg) rotateX(${turns - x}deg)`;
  }

  setFace(v) {
    this.value = v;
    this.cube.style.transform = this.orientation(v);
    this.root.setAttribute('aria-label', `${this.label} · ${v}`);
  }

  startRolling(value) {
    if (this.rolling) return !!this.spin;
    this.rolling = true;
    this.root.classList.remove('is-pop', 'is-flash');
    this.root.classList.add('is-rolling');
    this.root.setAttribute('aria-label', this.label);
    if (this.badge) this.badge.hidden = true;
    if (this.root.closest('.effects-off') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    // Pentru oaspete, cubul continuă să se rotească până la răspunsul gazdei.
    this.spin = this.cube.animate?.([
      { transform: this.cube.style.transform },
      { transform: this.orientation(value ?? this.value, 360) },
    ], { duration: ROLL_ANIM_MS, easing: value ? 'cubic-bezier(.15,.55,.42,1)' : 'linear',
      iterations: value ? 1 : Infinity, fill: 'forwards' });
    return !!this.spin;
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
