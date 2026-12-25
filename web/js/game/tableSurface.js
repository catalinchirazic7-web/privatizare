import { createWeatherGpu } from './weatherGpu.js';
import { loadImage } from '../ui/dom.js';

// Se schimbă doar postavul verde. Desenul original rămâne sursa pentru toate inscripțiile.
export const SEASONS = Object.freeze(['lawn', 'winter', 'autumn']);
// Limitele chenarului din fiecare scanare. Eliminăm hârtia de la exterior fără a scala traseul.
const FRAMES = {
  new: [66, 32, 1536, 1031],
  marea: [45, 37, 3806, 2590],
  national: [45, 37, 3806, 2590],
};

export function drawPrint(ctx, image, layout, x, y, width, height) {
  const [left, top, right, bottom] = FRAMES[layout] ?? [0, 0, image.naturalWidth, image.naturalHeight];
  const sx = width / image.naturalWidth, sy = height / image.naturalHeight;
  ctx.drawImage(image, left, top, right - left, bottom - top,
    x + left * sx, y + top * sy, (right - left) * sx, (bottom - top) * sy);
}

export function feltCoverage(r, g, b) {
  return Math.max(0, Math.min(1, (g - r - 6) / 42, (g - b) / 15, (g - 22) / 55));
}

// Decupăm o singură dată postavul. Tot ce este imprimat se desenează peste peisaj.
export function seasonalBoard(image, layout) {
  const surface = document.createElement('canvas');
  const w = surface.width = Math.min(image.naturalWidth, 2400);
  const h = surface.height = Math.round(w * image.naturalHeight / image.naturalWidth);
  const ctx = surface.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  drawPrint(ctx, image, layout, 0, 0, w, h);
  const board = ctx.getImageData(0, 0, w, h);

  const art = board.data;
  for (let i = 0; i < art.length; i += 4) {
    art[i + 3] *= 1 - feltCoverage(art[i], art[i + 1], art[i + 2]);
  }
  ctx.putImageData(board, 0, 0);
  return surface;
}

const clamp = x => Math.max(0, Math.min(1, x));
const wave = x => Math.sin(x * Math.PI * 2);
const fract = x => x - Math.floor(x);
// Vremea nu consumă niciun număr aleatoriu din secvența zarurilor.
const noise = x => fract(Math.sin(47.43 * x + 9.2) * 43758.5453);
const smooth = x => clamp(x) ** 2 * (3 - 2 * clamp(x));

const GUST_SLOT = 15;
const RECOVERY = 30;

// Fiecare interval are o rafală cu pornire, durată, direcție și accelerație proprii.
export function windAt(seconds, seed = 0) {
  const cycle = Math.floor(seconds / GUST_SLOT);
  const key = seed + cycle * 9;
  const start = cycle * GUST_SLOT + .7 + noise(key) * (cycle ? 4.5 : 1.4);
  const duration = 4.5 + noise(key + 1) * 3.5;
  const dir = (cycle % 2 ? -1 : 1) * (noise(key + 2) < .18 ? -1 : 1);
  const curve = (noise(key + 3) - .5) * 1.25;
  const strength = .6 + .4 * noise(key + 4);
  const local = seconds - start;
  const u = clamp(local / duration);
  const progress = u + curve * u * (1 - u);
  const pulse = .76 + .2 * wave(.52 * local + key) + .1 * wave(1.31 * local);
  const speed = dir * strength * pulse * smooth((local + .8) / 1.6) * smooth((duration + 1 - local) / 2);
  return { cycle, key, start, duration, dir, curve, strength, speed, front: dir > 0 ? progress : 1 - progress };
}

// Inversăm traiectoria pentru a păstra momentul trecerii în fiecare punct, inclusiv după rafala următoare.
export function arrivalAt(wind, x) {
  const distance = wind.dir > 0 ? x : 1 - x;
  const k = 1 + wind.curve;
  const fraction = 2 * distance / (k + Math.sqrt(k * k - 4 * wind.curve * distance));
  return wind.start + fraction * wind.duration;
}

export function exposedAt(wind, x, seconds) {
  const arrival = arrivalAt(wind, x);
  return smooth((seconds - arrival) / .55) * smooth((arrival + RECOVERY - seconds) / (RECOVERY - 3));
}

function pathY(key, x) {
  const center = .29 + .42 * noise(key + 5);
  const phase = noise(key + 6);
  return center + .12 * wave((.45 + .62 * noise(key + 7)) * x + phase) + .04 * wave(2.2 * x + phase);
}

function canvasNode(className = '') {
  const node = document.createElement('canvas');
  node.className = className;
  node.setAttribute('aria-hidden', 'true');
  return node;
}

// Zgomot interpolat la mai multe scări pentru petece și dâre alungite în sensul vântului.
const field = Float32Array.from({ length: 16384 }, (_, i) => noise(i) - .5);
function grain(x, y) {
  const pos = (Math.floor(x) + Math.floor(y) * 127) & 16383;
  const u = smooth(fract(x)), v = smooth(fract(y));
  return (1 - v) * ((1 - u) * field[pos] + u * field[(pos + 1) & 16383])
    + v * ((1 - u) * field[(pos + 127) & 16383] + u * field[(pos + 128) & 16383]);
}

function clearing({ key, strength }) {
  const strip = canvasNode();
  const w = strip.width = 960, h = strip.height = 540;
  const c = strip.getContext('2d');
  const mask = c.createImageData(w, h);
  for (let i = 0; i < w; i++) {
    const x = i / w, mid = Math.round(pathY(key, x) * h);
    const spread = strength * (25 + 10 * wave(x * 3 + key) + 6 * wave(13 * x));
    for (let j = Math.max(0, mid - 86); j <= Math.min(h - 1, mid + 86); j++) {
      const streaks = grain(i / 77, j / 24) * 34 + grain(i / 29, j / 7) * 26
        + grain(i / 9, j / 4) * 16 + grain(i / 2, j / 2) * 11;
      const depth = spread - Math.abs(j - mid) + streaks;
      mask.data[(j * w + i) * 4 + 3] = 255 * smooth((depth + 8) / 17);
    }
  }
  c.putImageData(mask, 0, 0);
  return strip;
}

// Suprapunem doar măștile încă vizibile. Dedesubt apare scanarea tablei curente,
// cu aceeași poziție și mărire ca traseul de pe stratul superior.
function drawClearings(c, scratch, trails, board, seconds, w, h) {
  if (!board.boardImg || !trails.length) return;
  const { width, height } = scratch.canvas;
  for (const { wind, strip } of trails) {
    const mask = scratch.createLinearGradient(0, 0, width, 0);
    for (let i = 0; i <= 48; i++) {
      mask.addColorStop(i / 48, `rgba(0,0,0,${exposedAt(wind, i / 48, seconds)})`);
    }
    scratch.globalCompositeOperation = 'copy';
    scratch.drawImage(strip, 0, 0, width, height);
    scratch.globalCompositeOperation = 'destination-in';
    scratch.fillStyle = mask;
    scratch.fillRect(0, 0, width, height);
    c.drawImage(scratch.canvas, 0, 0, w, h);
  }
  const { bw, bh, cssW, cssH } = board.layout;
  const { x, y } = board.toScreen(0, 0);
  const { A } = board.transform();
  c.save();
  c.globalCompositeOperation = 'source-in';
  c.scale(w / cssW, h / cssH);
  drawPrint(c, board.boardImg, board.catalog.layout, x, y, bw * A, bh * A);
  c.restore();
}

// Rădăcinile stau fixe. Vârfurile se îndoaie cu o întârziere diferită în fiecare smoc.
function drawLawn(c, blades, wind, t, w, h) {
  const colors = ['#021d19ac', '#609f357d', '#a5d6668c', '#d2ea7f75'];
  const size = Math.min(w / 1120, h / 580);
  for (let k = 0; k < colors.length; k++) {
    c.fillStyle = colors[k];
    c.beginPath();
    for (let i = k; i < blades.length; i += colors.length) {
      const blade = blades[i], x = blade.x * w, y = blade.y * h;
      const windDelay = (blade.x - wind.front) * 4 + .44 * wave(blade.y + t * .16);
      const bend = .2 * wave(t * .49 + blade.phase) + wind.speed * (1.35 / (1 + windDelay ** 2) + .28);
      const lean = blade.lean + bend;
      const length = blade.length * size / Math.sqrt(1 + .68 * lean ** 2);
      const tip = x + length * lean;
      c.moveTo(x - size, y);
      c.quadraticCurveTo(x + lean * 1.6, y - length * .62, tip, y - length);
      c.quadraticCurveTo(x + lean * 2.8 + size, y - length * .54, x + size, y);
    }
    c.fill();
  }
  const shade = c.createLinearGradient(0, 0, w, h * .22);
  for (let i = 0; i <= 24; i++) {
    const amount = wave(i / 14 + .25 * Math.cos(t * Math.PI / 12) + .06 * wave(t * .35));
    shade.addColorStop(i / 24, amount > 0 ? `rgba(255,244,146,${amount * .095})` : `rgba(0,25,14,${-amount * .21})`);
  }
  c.fillStyle = shade;
  c.fillRect(0, 0, w, h);
}

function sprite(c, atlas, index, size) {
  if (!atlas || index < 0) {
    c.fillStyle = '#fff';
    c.beginPath();
    c.arc(0, 0, size * .5, 0, 2 * Math.PI);
    c.fill();
    return;
  }
  const sw = atlas.naturalWidth / 3, sh = atlas.naturalHeight / 3;
  c.drawImage(atlas, index % 3 * sw, Math.floor(index / 3) * sh, sw, sh, -size / 2, -size / 2, size, size);
}

function fall(c, gpu, particles, atlas, snow, wind, t, dt, w, h) {
  const scale = Math.min(1.35, w / 1160, h / 560);
  for (const p of particles) {
    const phase = fract(p.offset + t / p.period);
    const altitude = Math.max(0, 1 - phase / .83);
    const flutter = Math.sin(t * p.rate + p.offset * 5);
    // Inerție în aer, frecare după aterizare. Vântul mai împinge și particula de pe sol.
    const eddy = .19 * wave(t * .53 + p.land) + .1 * wave(t * .82 + p.x);
    const gust = wind.speed * (1 + eddy - .56 * Math.min(1, Math.abs(wind.front - p.x)));
    const target = gust * (snow ? .28 : .23) + altitude * flutter * (snow ? .021 : .064);
    p.vx += (target - p.vx) * Math.min(1, dt * (altitude ? 2 : 5));
    p.x = fract((p.x + .05 + p.vx * dt * (altitude ? 1 : .6)) / 1.1) * 1.1 - .05;
    const x = p.x * w, y = h * (p.land - altitude * (p.land + .09));
    const size = p.size * scale * (1 + .52 * altitude);
    const opacity = smooth(phase * 16) * smooth((1 - phase) * 8);
    const angle = p.offset * 7 + phase * 4 + p.vx * 3;
    if (p.index >= 0 && altitude < .31) {
      const sx = x + 3 + altitude * 35, sy = y + 4 + altitude * 110;
      const shadow = opacity * (.23 - altitude * .72);
      if (gpu) gpu.add(sx, sy, size, angle, .78, .4, 0, -2, shadow);
      else {
        c.save();
        c.globalAlpha = shadow;
        c.fillStyle = '#122239';
        c.beginPath();
        c.ellipse(sx, sy, size * .39, size * .2, angle, 0, Math.PI * 2);
        c.fill();
        c.restore();
      }
    }
    // Frunza se rotește în jurul a două axe, apoi se așază pe sol.
    const tilt = Math.min(1, altitude * 6);
    const scaleX = Math.cos(flutter * 1.4 * tilt);
    const scaleY = Math.cos(tilt * Math.sin(t * p.rate * .64) * 1.1);
    const skew = .25 * tilt * flutter;
    const alpha = opacity * (snow ? .96 : .9);
    if (gpu) {
      gpu.add(x, y, size, angle, scaleX, scaleY, skew, p.index, alpha);
      continue;
    }
    c.save();
    c.globalAlpha = alpha;
    c.translate(x, y);
    c.rotate(angle);
    c.transform(scaleX, skew, 0, scaleY, 0, 0);
    sprite(c, atlas, p.index, size);
    c.restore();
  }
}

// Frunze târâte pe jos sau pulbere de zăpadă ridicată chiar pe frontul rafalei.
function sweep(c, atlas, snow, wind, t, w, h) {
  const strength = Math.abs(wind.speed);
  if (!strength) return;
  for (let i = 0; i < (snow ? 140 : 32); i++) {
    const x = wind.front + wind.dir * (noise(3 * i) * .32 - .19 + .025 * wave(t * .49 + i));
    if (x < -.03 || x > 1.03) continue;
    const hop = Math.abs(wave(t * .45 + i * .38));
    const y = h * (pathY(wind.key, x) + .17 * (noise(3 * i + 1) - .5));
    const size = (snow ? 1 + 6 * noise(3 * i + 2) : 14 + 31 * noise(3 * i + 2)) * Math.min(1.35, w / 1150);
    c.save();
    c.translate(x * w, y);
    c.globalAlpha = strength;
    if (!snow) {
      c.fillStyle = '#190f1280';
      c.beginPath();
      c.ellipse(2, 3, size * .32, size * .095, .2, 0, 2 * Math.PI);
      c.fill();
    }
    c.translate(0, -hop * size * .6);
    c.rotate(i + wind.dir * t * 3.8);
    c.scale(1, 1 - .72 * hop);
    sprite(c, atlas, snow ? -1 : i % 6, size);
    c.restore();
  }
}

/** Două planuri independente de bucla de desen a pionilor. Ascunderea jocului suspendă ambele. */
export function weatherLayer(wrap, theme, board) {
  if (!SEASONS.includes(theme)) return null;
  const lawn = theme === 'lawn', snow = theme === 'winter';
  const base = document.createElement('div');
  base.className = 'season-ground';
  let ground = canvasNode('wind-ground');
  let sky = lawn ? null : canvasNode('table-weather');
  base.append(ground);
  wrap.prepend(base);
  if (sky) wrap.append(sky);
  let c, air, gpu, initialized = false;
  const compact = window.matchMedia('(max-height: 540px)').matches;
  const count = snow ? (compact ? 49 : 94) : (compact ? 12 : 23);
  const particles = lawn ? [] : Array.from({ length: count }, (_, i) => {
    const powder = snow && i % 4 !== 0;
    return {
      x: noise(i), vx: 0, offset: noise(i + 11), period: (snow ? 5 : 6) + noise(i + 12) * 5,
      rate: 1.4 + noise(i + 2) * 2, land: .3 + noise(i + 19) * .69,
      index: powder ? -1 : snow ? 6 + i % 3 : i % 6,
      size: powder ? 2 + i % 5 : snow ? 15 + i % 10 : 26 + i % 15,
    };
  });
  const blades = lawn ? Array.from({ length: compact ? 1400 : 3600 }, (_, i) => ({
    x: noise(i), y: noise(i + 9), phase: noise(i + 3),
    length: 7 + 13 * noise(i + 6), lean: .8 * noise(i + 22) - .4,
  })) : [];
  const seed = Date.now() % 100000;
  const trails = [];
  let atlas, scratch, request, previous, time = 0;
  if (!lawn) {
    loadImage('assets/particule.webp').then(img => { atlas = img; });
    const buffer = canvasNode();
    buffer.width = compact ? 640 : 960;
    buffer.height = compact ? 360 : 540;
    scratch = buffer.getContext('2d');
  }
  function frame(now) {
    request = requestAnimationFrame(frame);
    if (previous != null && now - previous < (gpu ? 32 : 39)) return;
    const dt = previous == null ? 0 : Math.min(.12, (now - previous) / 1000);
    time += dt;
    previous = now;
    const wind = windAt(time, seed);
    const { width: w, height: h } = ground;
    c?.clearRect(0, 0, w, h);
    if (lawn) {
      if (gpu) gpu.draw(time, wind);
      else drawLawn(c, blades, wind, time, w, h);
      return;
    }
    if (time >= wind.start && trails.at(-1)?.wind.cycle !== wind.cycle) {
      trails.push({ wind, strip: clearing(wind) });
    }
    const oldest = trails[0]?.wind;
    if (oldest && time >= oldest.start + oldest.duration + RECOVERY) trails.shift();
    drawClearings(c, scratch, trails, board, time, w, h);
    sweep(c, atlas, snow, wind, time, w, h);
    air?.clearRect(0, 0, w, h);
    fall(air, gpu, particles, atlas, snow, wind, time, dt, w, h);
    gpu?.draw(time, wind, atlas);
  }

  // La pierderea contextului (de exemplu după suspendarea pe mobil), păstrăm
  // poziția particulelor și urmele rafalelor, schimbând numai stratul afectat.
  function fallback() {
    cancelAnimationFrame(request);
    const replacement = canvasNode(gpu.canvas.className);
    gpu.canvas.replaceWith(replacement);
    gpu.dispose();
    gpu = null;
    if (lawn) ground = replacement;
    else sky = replacement;
    if (lawn) c = ground.getContext('2d');
    else air = sky.getContext('2d');
    resize.disconnect();
    resize.observe(ground);
  }

  if (!globalThis.ResizeObserver) return () => { base.remove(); sky?.remove(); };
  // Inițializarea GPU poate înlocui canvasul observat. O facem după notificare,
  // ca redimensionarea sau rotirea ecranului să nu declanșeze o buclă de observații.
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(request);
    request = requestAnimationFrame(sizeLayers);
  });
  function sizeLayers() {
    previous = null;
    const { clientWidth: w, clientHeight: h } = ground;
    if (!w || !h) return;
    if (!initialized) {
      initialized = true;
      gpu = createWeatherGpu(lawn ? ground : sky, blades, count, fallback);
      if (gpu && lawn) {
        resize.disconnect();
        ground = gpu.canvas;
        resize.observe(ground);
      } else {
        c = ground.getContext('2d');
        if (gpu) sky = gpu.canvas;
        else air = sky?.getContext('2d');
      }
    }
    const scale = Math.min(window.devicePixelRatio || 1, 1440 / w, 960 / h);
    for (const layer of [ground, sky]) {
      if (!layer) continue;
      if (layer.width !== Math.round(w * scale)) layer.width = Math.round(w * scale);
      if (layer.height !== Math.round(h * scale)) layer.height = Math.round(h * scale);
    }
    request = requestAnimationFrame(frame);
  }
  resize.observe(ground);
  return () => {
    resize.disconnect();
    cancelAnimationFrame(request);
    gpu?.dispose();
    base.remove();
    sky?.remove();
  };
}
