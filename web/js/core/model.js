// Date de bază: culorile pionilor, tipurile de căsuțe și încărcarea catalogului din JSON.
// Port din data/model/*.kt și GameRepository.kt.

/** Culorile afișate la alegerea pionului în web. */
export const PAWN_COLORS = Object.freeze([
  { key: 'ROSU', name: 'Roșu', hex: '#D32F2F', img: 'img/pawn_rosu.webp', dark: false },
  { key: 'ALBASTRU', name: 'Albastru', hex: '#1976D2', img: 'img/pawn_albastru.webp', dark: false },
  { key: 'GALBEN', name: 'Galben', hex: '#FBC02D', img: 'img/pawn_galben.webp', dark: false },
  { key: 'MOV', name: 'Mov', hex: '#7B1FA2', img: 'img/pawn_mov.webp', dark: false },
  { key: 'PORTOCALIU', name: 'Portocaliu', hex: '#F57C00', img: 'img/pawn_portocaliu.webp', dark: false },
  { key: 'NEGRU', name: 'Negru', hex: '#263238', img: 'img/pawn_negru.webp', dark: false },
]);

/** Culorile suplimentare din Android sunt acceptate în camerele mixte. */
export const PAWN_BY_KEY = Object.freeze(Object.fromEntries([
  ...PAWN_COLORS,
  { key: 'VERDE', name: 'Verde', hex: '#388E3C', img: 'img/pawn_verde.webp', dark: false },
  { key: 'ALB_ARGINTIU', name: 'Alb/Argintiu', hex: '#ECEFF1', img: 'img/pawn_alb.webp', dark: false },
].map((c) => [c.key, c])));

export const TILE = Object.freeze({
  START: 'START',
  PROPERTY: 'PROPERTY',
  LOTO: 'LOTO',
  TELEX: 'TELEX',
  BANK: 'BANK',
  BANK_DIVIDEND: 'BANK_DIVIDEND',
  CASA: 'CASA',
  SALA: 'SALA',
  RECHEMAT: 'RECHEMAT',
});

/**
 * Încarcă cele trei fișiere JSON și le transformă în structuri folosite de motor.
 * @returns {Promise<{board, positions, decks, startMarker, actions, loto, telex, cardArt}>}
 */
/** Fotografiile disponibile și proporțiile lor. */
export const BOARD_LAYOUTS = Object.freeze({
  old: { image: 'img/tabla_privatizare.webp', aspect: 1600 / 1131 },
  new: { image: 'img/tabla_noua.webp', aspect: 1600 / 1073 },
  marea: { image: 'assets/tabla-marea-privatizare.webp' },
});

export async function loadCatalog(baseUrl = './data/') {
  const [boardJson, boardNewJson, actionsJson, cardsJson, mareaJson, nationalJson] = await Promise.all([
    fetchJson(`${baseUrl}board.json`),
    fetchJson(`${baseUrl}board_new.json`),
    fetchJson(`${baseUrl}actions.json`),
    fetchJson(`${baseUrl}cards.json`),
    fetchJson(`${baseUrl}marea.json`),
    fetchJson(`${baseUrl}national.json`),
  ]);
  return buildCatalog(boardJson, actionsJson, cardsJson, boardNewJson, mareaJson, nationalJson);
}

/** Transformă JSON-urile (deja citite) în catalogul folosit de motor. Funcție pură. */
export function buildCatalog(boardJson, actionsJson, cardsJson, boardNewJson = null, mareaJson = null, nationalJson = null) {
  const loto = parseLoto(cardsJson.loto);
  const telex = parseTelex(cardsJson.telex);
  const catalog = {
    board: parseBoard(boardJson.spaces),
    actions: parseActions(actionsJson.properties),
    loto,
    telex,
    cardArt: cardArtMap(loto, telex),
    layouts: {
      old: layoutOf(boardJson, 'old'),
      new: boardNewJson ? layoutOf(boardNewJson, 'new') : layoutOf(boardJson, 'old'),
    },
  };
  if (mareaJson) {
    const properties = new Map(mareaJson.properties.map((p) => [p.index, p]));
    const board = catalog.board.map((tile) => {
      const property = properties.get(tile.index);
      if (property) return { ...tile, type: TILE.PROPERTY, name: property.name, propertyId: property.id };
      if (tile.type === TILE.SALA) return { ...tile, drawOnLanding: 'TELEX' };
      if (tile.type === TILE.BANK) return { ...tile, drawOnLanding: 'LOTO' };
      return tile;
    });
    const addedActions = parseActions(mareaJson.properties);
    for (const action of Object.values(addedActions)) action.textOnly = true;
    catalog.marea = { board, actions: { ...catalog.actions, ...addedActions } };
    catalog.layouts.marea = mareaLayout(mareaJson);
  }
  if (nationalJson && catalog.marea) {
    const actions = parseActions(nationalJson.properties);
    const board = catalog.marea.board.map(tile => tile.type === TILE.CASA ? { ...tile, estateTax: true } : tile);
    const replacements = new Map();
    for (const entry of nationalJson.properties) {
      const tile = board[entry.index];
      if (tile?.propertyId) replacements.set(tile.propertyId, entry);
      board[entry.index] = { ...tile, propertyId: entry.id, name: entry.name };
      Object.assign(actions[entry.id], { national: true, textOnly: true, branch: entry.branch, history: entry.history, source: entry.source });
    }
    const telex = catalog.telex.map((card) => {
      const pay = card.effects.find((effect) => effect.propertyId && replacements.has(effect.propertyId));
      if (!pay) return card;
      const entry = replacements.get(pay.propertyId);
      return { ...card, id: 'national_' + card.id,
        targetCompanyId: card.targetCompanyId ? entry.id : card.targetCompanyId,
        text: `Achită ${pay.amount} ECU pentru serviciile oferite de ${entry.name}.`,
        effects: card.effects.map((effect) => effect.propertyId && replacements.has(effect.propertyId)
          ? { ...effect, propertyId: replacements.get(effect.propertyId).id } : effect) };
    });
    catalog.national = { board, actions, telex };
    catalog.layouts.national = { ...catalog.layouts.marea, image: 'assets/tabla-nationala.webp' };
  }
  applyLayout(catalog, 'old');
  return catalog;
}

function mareaLayout(json) {
  const { width, height } = json.coordinateSpace;
  return {
    ...BOARD_LAYOUTS.marea,
    aspect: width / height,
    positions: json.centers.map(([x, y]) => [x / width, y / height]),
    tileOutlines: Object.fromEntries(Object.entries(json.tileOutlines ?? {}).map(([index, points]) => [
      index, points.map(([x, y]) => [x / width, y / height]),
    ])),
    startMarker: [json.start.x / width, json.start.y / height],
    decks: Object.fromEntries(Object.entries(json.decks).map(([kind, { x, y, w, h }]) => [
      kind, { x: x / width, y: y / height, w: w / width, h: h / height },
    ])),
  };
}

function layoutOf(json, name) {
  return {
    positions: parsePositions(json.spaces),
    decks: parseDecks(json.decks ?? {}),
    startMarker: json._meta?.start ? [json._meta.start.x, json._meta.start.y] : [0.125, 0.908],
    ...BOARD_LAYOUTS[name],
  };
}

/** Pune în catalog pozițiile și fotografia unei table ('old' sau 'new'). */
export function applyLayout(catalog, name) {
  const L = catalog.layouts[name] ? name : 'old';
  const layout = catalog.layouts[L];
  catalog.layout = L;
  catalog.positions = layout.positions;
  catalog.tileOutlines = layout.tileOutlines ?? {};
  catalog.decks = layout.decks;
  catalog.startMarker = layout.startMarker;
  catalog.boardImage = layout.image;
  catalog.boardAspect = layout.aspect;
  return catalog;
}

async function fetchJson(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Nu pot încărca ${url} (${res.status})`);
  return res.json();
}

export function parseBoard(spaces) {
  return [...spaces]
    .sort((a, b) => a.index - b.index)
    .map((o) => {
      const base = { index: o.index, name: o.name };
      switch (o.type) {
        case 'START':
          return { ...base, type: TILE.START };
        case 'PROPRIETATE':
          return { ...base, type: TILE.PROPERTY, propertyId: o.propertyId };
        case 'LOTO':
          return { ...base, type: TILE.LOTO };
        case 'TELEX':
          return { ...base, type: TILE.TELEX };
        case 'BANCA':
          return { ...base, type: TILE.BANK };
        case 'BANCA_DIVIDEND':
          return { ...base, type: TILE.BANK_DIVIDEND };
        case 'COLT':
          if (o.name.startsWith('SALA')) return { ...base, type: TILE.SALA };
          if (o.name.startsWith('CASA')) return { ...base, type: TILE.CASA };
          if (o.name.startsWith('RECHEMAT')) return { ...base, type: TILE.RECHEMAT };
          throw new Error(`Colț necunoscut: ${o.name}`);
        default:
          throw new Error(`Tip de căsuță necunoscut: ${o.type}`);
      }
    });
}

export function parsePositions(spaces) {
  return [...spaces].sort((a, b) => a.index - b.index).map((o) => [o.x, o.y]);
}

export function parseDecks(decks) {
  const out = {};
  for (const [k, d] of Object.entries(decks)) out[k] = { x: d.x, y: d.y, w: d.w, h: d.h };
  return out;
}

export function parseActions(properties) {
  const out = {};
  for (const o of properties) {
    out[o.id] = {
      id: o.id,
      name: o.name,
      titlePrice: o.titlePrice,
      titleTax: o.titleTax,
      annexes: o.anexe.map((a, j) => ({ index: j + 1, name: a.name, price: a.price, profit: a.profit })),
    };
  }
  return out;
}

export function parseLoto(arr) {
  return arr.map((o) => {
    const kind = { W: 'W', L: 'L', N: 'N' }[o.kind];
    if (!kind) throw new Error('Tip LOTO necunoscut');
    return { id: o.id, kind, amount: o.amount ?? 0, text: o.text };
  });
}

export function parseTelex(arr) {
  return arr.map((o) => ({
    id: o.id,
    text: o.text,
    effects: o.effects.map((e) => ({ ...e })),
    beneficiaryType: o.beneficiaryType || null,
    targetCompanyId: o.targetCompanyId || null,
    handwritten: o.handwritten === true,
  }));
}

/** Id-ul cartonașului -> fotografia lui (cheia e id-ul; textul nu e unic). */
export function cardArtMap(loto, telex) {
  const out = {};
  for (const c of loto) out[c.id] = `carti/${c.id}.webp`;
  for (const c of telex) out[c.id] = `carti/${c.id}.webp`;
  return out;
}

/** Fotografiile unei firme: titlul (page 0) sau anexa n. */
export function actionArtPath(propertyId, annex = 0) {
  return annex <= 0 ? `carti/act_${propertyId}_t.webp` : `carti/act_${propertyId}_a${annex}.webp`;
}

export function propertyIconPath(propertyId) {
  return `carti/icon_${propertyId}.webp`;
}

// Forma este opțională, independentă de culoarea unică a locului.
// Dreptunghiurile conțin numai figurina, fără piedestal.
export const PIECE_ART = 'assets/miniaturi-pioni.webp';
export const PIECES = [
  { id: 'statue', label: 'Statuie', rect: [43, 0, 330, 414] },
  { id: 'car', label: 'Mașină', rect: [384, 90, 468, 282] },
  { id: 'astronaut', label: 'Astronaut', rect: [924, 0, 245, 409] },
  { id: 'dog', label: 'Câine', rect: [17, 418, 341, 401] },
  { id: 'santa', label: 'Moș Crăciun', rect: [437, 416, 330, 417] },
  { id: 'train', label: 'Locomotivă', rect: [827, 455, 427, 331] },
  { id: 'cat', label: 'Pisică', rect: [48, 834, 268, 418] },
  { id: 'ship', label: 'Vapor', rect: [362, 891, 450, 310] },
  { id: 'plane', label: 'Biplan', rect: [817, 907, 437, 318] },
];

export function pieceFields(piece) {
  return PIECES.some(p => p.id === piece) ? { piece } : {};
}
