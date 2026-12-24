// Vignete pentru ofertele de titlu. Ceasul și particulele sunt independente de zar și de Firebase.
import { loadImage } from '../ui/dom.js';
import { propertyFrame } from './propertyStories.js';

const sets = {
  city: ['unirii', 'lipscani', 'circumvalatiunii', 'piata_romana', 'piata_victoriei', 'taberei',
    'lahovary', 'continental', 'ambasador', 'national_3', 'national_4', 'national_14', 'national_28', 'national_31'],
  forest: ['padurea_verde', 'comtim', 'national_7'],
  snow: ['calea_sagului', 'national_9', 'national_22'],
  stadium: ['poli'],
  foundry: ['atelier_cfr', 'metalo_tim', 'umt', 'national_1', 'national_6', 'national_11', 'national_12', 'national_20'],
  plant: ['kandia', 'national_5', 'national_8', 'national_15', 'national_16', 'national_24', 'national_33'],
  road: ['national_2', 'national_17', 'national_21', 'national_25', 'national_27'],
  railway: ['maria', 'national_13', 'national_23'],
  harbor: ['national_10', 'national_19'],
  sky: ['aviatica'],
  workshop: ['electromotor', 'helicon', 'televiziune', 'timisoreana', 'ohm', 'memorii', 'prichindel',
    'guban', 'telefoane', 'celuloza', 'dura', 'unu_iunie', 'azur', 'solventul',
    'national_18', 'national_26', 'national_29', 'national_30', 'national_32'],
};
const settings = new Map(Object.entries(sets).flatMap(([kind, ids]) => ids.map(id => [id, kind])));

export function sceneFor(id) {
  return settings.get(id);
}

export function previewTitle(state, dialog) {
  if (dialog?.type !== 'BUY' || dialog.offer.option.type !== 'TITLE') return null;
  const id = dialog.offer.propertyId;
  // Nivelul zero înseamnă titlu cumpărat fără anexe.
  if (!sceneFor(id) || state.players.some(p => Object.hasOwn(p.ownedProperties, id))) return null;
  return id;
}

// Repere pe imagine, în fracții din latura cadrului.
const wheelContact = {
  maria: .96, national_2: .88, national_13: .82, national_17: .91, national_21: .76,
  national_23: .74, national_25: .71, national_27: .79,
};
const vents = {
  kandia: [.67, .06], national_1: [.72, .07], national_5: [.55, .08], national_6: [.67, .13],
  national_8: [.85, .11], national_15: [.66, .22], national_16: [.24, .12], national_24: [.42, .16],
  national_33: [.27, .05], national_9: [.25, .48], national_22: [.52, .66],
  timisoreana: [.3, .04], solventul: [.28, .4],
};
const welds = {
  atelier_cfr: [.58, .73], metalo_tim: [.39, .74], umt: [.7, .7], national_1: [.62, .72],
  national_6: [.43, .49], national_11: [.75, .61], national_12: [.49, .81], national_20: [.32, .62],
  national_19: [.33, .54], national_30: [.47, .77], electromotor: [.21, .64],
};
const TAU = Math.PI * 2;
const wrap = (n, limit) => (n % limit + limit) % limit;
const noise = n => wrap(Math.sin(n * 34.81 + 2.7) * 12748.11, 1);

function disc(c, x, y, radius, color) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, radius, 0, TAU);
  c.fill();
}

function glow(c, x, y, radius, color) {
  const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, 'transparent');
  c.fillStyle = gradient;
  c.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function light(c, x, y, radius) {
  c.save();
  c.globalCompositeOperation = 'lighter';
  glow(c, x, y, radius, '#ffa137a0');
  disc(c, x, y, 1.7, '#fff5ca');
  c.restore();
}

// Un plan îndepărtat cu relief, siluete de clădiri și ferestre la apus.
function skyline(c, kind, t, pan) {
  const winter = kind === 'snow';
  const blue = winter || kind === 'sky';
  const sky = c.createLinearGradient(0, 0, 0, 165);
  sky.addColorStop(0, blue ? '#214267' : '#203147');
  sky.addColorStop(.52, blue ? '#a9c7d7' : '#d18665');
  sky.addColorStop(1, blue ? '#fff1db' : '#ffcc80');
  c.fillStyle = sky;
  c.fillRect(0, 0, 480, 224);
  const sx = 365 + 12 * Math.sin(t * .45);
  glow(c, sx, 85, 104, '#ffcb7cdd');
  disc(c, sx, 85, 21, '#ffeed2');
  c.save();
  c.scale(1, .17);
  for (let i = 0; i < 16; i++) {
    glow(c, wrap(noise(i) * 720 + t * (i % 5 + 2), 720) - 120, 75 + noise(i + 11) * 580, 110, '#fff8ec61');
  }
  c.restore();
  if (kind === 'sky') return;
  const driving = kind === 'road' || kind === 'railway';
  const nature = driving || winter || kind === 'forest';
  for (const layer of [0, 1]) {
    const speed = driving ? -t * (layer ? 61 : 17) : pan * (layer ? .48 : .22);
    c.fillStyle = layer ? '#243b41' : '#454659ad';
    c.beginPath();
    c.moveTo(-2, 180);
    for (let x = -2; x <= 490; x += 5) {
      const px = x + speed;
      const ridge = Math.sin(px * .027) * 13 + Math.cos(px * .071) * 5 + Math.sin(px * .169) * 2;
      c.lineTo(x, 123 + layer * 24 + ridge * (winter ? 2 : 1));
    }
    c.lineTo(490, 180);
    c.fill();
    for (let i = 0; i < 36; i++) {
      const x = wrap(18 * i - speed, 648) - 40;
      const y = 158 + layer * 12 - (nature ? 38 : 68) * noise(i + 54 * layer);
      c.fillStyle = layer ? '#152b32' : '#3c3b48c9';
      if (nature) {
        c.beginPath();
        c.moveTo(x, y - 10);
        c.lineTo(x - 15, 174);
        c.lineTo(x + 15, 174);
        c.fill();
      } else {
        c.fillRect(x, y, 19, 178 - y);
        c.fillStyle = '#ffd897bd';
        for (let j = 0; j < 5; j++) {
          if (noise(i * 5 + j) > .53) c.fillRect(x + 4 + j % 2 * 8, y + j * 6 + 4, 4, 2);
        }
      }
    }
  }
  const water = kind === 'harbor';
  const base = c.createLinearGradient(0, 168, 0, 224);
  base.addColorStop(0, winter ? '#d9e8ef' : water ? '#4e808c' : '#866754');
  base.addColorStop(1, winter ? '#6d8392' : '#121d23');
  c.fillStyle = base;
  c.fillRect(0, 168, 480, 56);
  for (let i = 0; i < 80; i++) {
    const x = wrap(noise(i + 2) * 510 + (water ? 15 : driving ? 135 : 0) * t, 510) - 20;
    c.fillStyle = water ? (i % 2 ? '#fbd3a3b3' : '#b4eaf399') : '#0002';
    c.fillRect(x, 170 + noise(i) * 54, 2 + noise(i + 7) * 23, 1);
  }
  if (driving) {
    c.fillStyle = '#34383d';
    c.fillRect(0, 179, 480, 45);
    if (kind === 'railway') {
      c.fillStyle = '#725446';
      for (let i = 0; i < 20; i++) c.fillRect(wrap(i * 26 + t * 225, 520) - 22, 185, 13, 30);
      for (const y of [187, 203]) {
        c.fillStyle = '#171d22';
        c.fillRect(0, y, 480, 6);
        c.fillStyle = '#a89482';
        c.fillRect(0, y, 480, 2);
      }
    } else {
      c.fillStyle = '#ffeac5b5';
      for (let i = 0; i < 6; i++) c.fillRect(wrap(i * 110 + t * 225, 660) - 100, 215, 62, 3);
    }
  }
}

function interior(c, t) {
  c.fillStyle = '#1e2428';
  c.fillRect(0, 0, 480, 224);
  c.save();
  c.translate(5 * Math.cos(t * .6), 0);
  glow(c, 86, 62, 230, '#bd7348');
  for (let i = 0; i < 6; i++) {
    c.fillStyle = i < 3 ? '#fac586' : '#e69d55';
    c.fillRect(22 + i % 3 * 44, 8 + Math.floor(i / 3) * 64, 39, 59);
  }
  for (let row = 0; row < 3; row++) {
    c.fillStyle = '#0e1212';
    c.fillRect(316, 44 + 48 * row, 176, 6);
    for (let i = 0; i < 9; i++) {
      const height = 16 + noise(i + 12 * row) * 25;
      c.fillStyle = ['#60453a', '#553936', '#705c44', '#30444a'][(row + i) % 4];
      c.fillRect(321 + 18 * i, 44 + 48 * row - height, 13, height);
    }
  }
  c.restore();
  const wood = c.createLinearGradient(0, 0, 250, 230);
  wood.addColorStop(0, '#ffba63');
  wood.addColorStop(1, '#663520');
  c.fillStyle = wood;
  c.fillRect(0, 150, 480, 74);
  c.fillStyle = '#210e0a40';
  for (let i = 0; i < 85; i++) c.fillRect(noise(i) * 480, 150 + noise(i + 5) * 74, 10 + noise(i + 3) * 165, .7);
  glow(c, 95, 78, 180, '#ffda9d99');
}

function birds(c, t) {
  for (let i = 0; i < 6; i++) {
    const x = 530 - wrap(t * 45 + i * 17 + 50, 620);
    const y = 42 + Math.sin(t * .92 + i * .29) * 9 + Math.abs(3 - i) * 6;
    const flap = 5 * Math.sin(t * 9.5 + i);
    c.strokeStyle = '#19222fa6';
    c.lineWidth = 1.5;
    c.beginPath();
    c.moveTo(x - 6, y - flap);
    c.quadraticCurveTo(x - 2, y - 2, x, y);
    c.quadraticCurveTo(x + 2, y - 2, x + 6, y - flap);
    c.stroke();
  }
}

function steam(c, t, x, y) {
  for (let i = 0; i < 14; i++) {
    const age = wrap(t / 2.4 + i / 14, 1);
    c.globalAlpha = .72 * (1 - age);
    glow(c, x - 56 * age ** 1.4 + 3 * Math.sin(i + t), y - 71 * age,
      6 + age * 29, '#ffedd9dc');
  }
  c.globalAlpha = 1;
}

// Scânteile urmează traiectorii balistice, cu o lumină neregulată la sursă.
function sparks(c, t, x, y) {
  const power = .54 + .23 * Math.cos(13 * t) + .18 * Math.sin(22 * t);
  c.save();
  c.globalCompositeOperation = 'lighter';
  glow(c, x, y, 11 + power * 28, '#ff6912da');
  for (let i = 0; i < 26; i++) {
    const age = wrap(t * 1.8 + i / 26, 1);
    const px = x + (noise(i) - .5) * 108 * age;
    const py = y - (35 + noise(i + 40) * 115) * age + 151 * age * age;
    c.globalAlpha = 1 - age;
    disc(c, px, py, 1.45 - age, '#ffb438');
  }
  c.restore();
}

// Coordonate de scenă 480 × 224. Subiectul își păstrează proporțiile, lumina și decorul se mișcă separat.
function drawScene(c, t, id, image, frame) {
  const kind = sceneFor(id);
  const pan = 26 * Math.cos(t * .58 + 1);
  const indoors = kind === 'workshop';
  const flying = kind === 'sky';
  const winter = kind === 'snow';
  if (indoors) interior(c, t);
  else {
    skyline(c, kind, t, pan);
    if (!flying && !winter) birds(c, t);
  }
  const compact = frame.src.endsWith('-national.webp');
  const travelling = flying || kind === 'road' || kind === 'railway';
  const zoom = 1 - .095 * Math.exp(-t * 2.4) + .022 * Math.sin(t * .84);
  const size = (compact ? 226 : travelling ? 209 : 180) * zoom;
  const x = 240 - size / 2 + pan * (travelling ? 1.7 : .6);
  const baseline = wheelContact[id];
  const y = flying ? 95 - size / 2 + 11 * Math.sin(t * 1.4)
    : baseline ? 196 - size * baseline : (compact ? 223 : 204) - size;
  if (!flying) {
    c.save();
    c.translate(x + size * .5, 196);
    c.scale(1, travelling ? .065 : .14);
    glow(c, 0, 0, size * .75, '#090709f2');
    c.restore();
  }
  const w = image.naturalWidth / frame.columns;
  const h = image.naturalHeight / frame.rows;
  c.drawImage(image, frame.x * w, frame.y * h, w, h, x, y, size, size);
  const point = ([u, v]) => [x + u * size, y + v * size];
  if (vents[id]) steam(c, t, ...point(vents[id]));
  if (welds[id]) sparks(c, t, ...point(welds[id]));
  if (id === 'ohm') light(c, ...point([.5, .29]), 76 + 8 * Math.sin(t * 4));
  if (id === 'televiziune' || id === 'memorii') {
    const [u, v] = point(id === 'televiziune' ? [.39, .6] : [.44, .29]);
    glow(c, u, v, 61, '#a6e3ff97');
    c.fillStyle = '#dbf0ff73';
    c.fillRect(u - 30, v - 21 + wrap(t * 43, 42), 60, 2);
  }
  if (kind === 'stadium') {
    for (const [u, v] of [[.18, .16], [.82, .15]]) light(c, ...point([u, v]), 30 + 9 * Math.sin(t * 3));
  }
  if (kind === 'city' || kind === 'stadium') {
    // Felinare în prim-plan.
    for (const lamp of [62, 417]) {
      const px = lamp + pan * 1.15;
      c.fillStyle = '#151d25';
      c.fillRect(px - 2, 99, 4, 106);
      c.fillRect(px - 5, 194, 10, 13);
      c.fillRect(px - 10, 83, 20, 4);
      c.fillStyle = '#ffce80';
      c.fillRect(px - 7, 87, 14, 14);
      light(c, px, 92, 54 + 4 * Math.sin(t * 2));
    }
  }
  if (kind === 'harbor') {
    for (let i = 0; i < 38; i++) {
      c.fillStyle = '#fff4bd99';
      c.fillRect(wrap(490 * noise(i) + t * 22, 490), 202 + 18 * noise(i + 2) + 2 * Math.sin(t * 4 + i), 12, 1);
    }
  }
  if (winter || indoors || kind === 'forest' || flying) {
    for (let i = 0; i < 48; i++) {
      const speed = 1 + noise(i) * 2;
      const px = wrap(noise(i + 9) * 480 + (flying ? 87 : 7) * t + 6 * Math.sin(t + i), 480);
      const py = wrap(noise(i + 4) * 224 + (winter ? 18 : -3) * speed * t, 224);
      if (flying) glow(c, px, 150 + py * .36, 76, '#fff3de22');
      else disc(c, px, py, speed * .7, winter ? '#ffffffe6' : '#ffe1a372');
    }
  }
  const shade = c.createRadialGradient(240, 104, 85, 240, 104, 267);
  shade.addColorStop(0, 'transparent');
  shade.addColorStop(1, '#061019af');
  c.fillStyle = shade;
  c.fillRect(0, 0, 480, 224);
}

/** Cele 24 de cadre pe secundă rulează numai cât oferta este vizibilă. */
export function createPropertyScene(id) {
  const frame = propertyFrame(id);
  if (!frame || !sceneFor(id)) return null;
  const canvas = document.createElement('canvas');
  canvas.className = 'property-film';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const scale = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(480 * scale);
  canvas.height = Math.round(224 * scale);
  ctx.scale(scale, scale);
  loadImage(frame.src).then(image => {
    if (!image) { canvas.remove(); return; }
    let start, previous = -Infinity;
    function frameAt(now) {
      if (!canvas.isConnected) return;
      start ??= now;
      if (now - previous >= 1000 / 24) {
        drawScene(ctx, (now - start) / 1000, id, image, frame);
        previous = now;
      }
      requestAnimationFrame(frameAt);
    }
    requestAnimationFrame(frameAt);
  });
  return canvas;
}
