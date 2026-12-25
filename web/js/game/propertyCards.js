// Aceeași pagină statică în fișa acțiunii, oferta de cumpărare și previzualizarea de pe tablă.
import { el, ecu } from '../ui/dom.js';
import { calculateRent } from '../core/actions.js';
import { actionArtPath } from '../core/model.js';

export function previewTitle(state, dialog) {
  if (dialog?.type !== 'BUY' || dialog.offer.option.type !== 'TITLE') return null;
  const id = dialog.offer.propertyId;
  // Un titlu revândut băncii nu mai este la prima privatizare.
  if (state.purchasedTitles?.includes(id) || state.players.some(p => Object.hasOwn(p.ownedProperties, id))) return null;
  return id;
}

export function propertyCard(prop, page = 0) {
  const annex = page ? prop.annexes[page - 1] : null;
  if (prop.textOnly) return factoryCard(prop, annex);
  return el('img', {
    alt: annex ? annex.name ?? `Anexa ${page}` : `Titlu de proprietate: ${prop.name}`,
    src: actionArtPath(prop.id, page),
  });
}

// Centrele emblemelor de pe tablă, în coordonate normalizate la lățimea de 1280.
const FACTORY_LABELS = {
  kandia: [422, 705, 27, 22, 'Fabrică de ciocolată și produse zaharoase'],
  unu_iunie: [964, 748, 25, 25, 'Fabrică de tricotaje și confecții'],
  comtim: [920, 137, 26, 24, 'Complex de creștere și industrializare a porcilor'],
  azur: [514, 136, 26, 25, 'Fabrică de lacuri, vopsele și detergenți'],
  umt: [194.5, 508.5, 25, 17, 'Uzinele Mecanice Timișoara'],
  solventul: [281, 650, 27, 20, 'Combinat petrochimic'],
};

function nationalEmblem(prop) {
  const index = Number(prop.id.slice('national_'.length)) - 1;
  return el('span', { class: 'national-emblem', 'aria-hidden': 'true',
    style: { backgroundPosition: `${index / 32 * 100}% center` } });
}

function nationalCardTable(prop, annex) {
  const tableRow = (label, price, level) => el('tr', null,
    el('th', { scope: 'row', text: label }),
    el('td', { text: price == null ? 'Nestabilit' : ecu(price) }),
    el('td', { text: ecu(calculateRent(prop, level)) }));
  const rows = annex ? [tableRow(annex.name, annex.price, annex.index)] : [
    tableRow('Titlu de proprietate', prop.titlePrice, 0),
    ...prop.annexes.map(a => tableRow(a.name, a.price, a.index)),
  ];
  return el('table', { class: 'national-card-table' },
    el('thead', null, el('tr', null, ...['Proprietate', 'Cost achiziție', 'Chirie totală'].map(
      text => el('th', { scope: 'col', text })))),
    el('tbody', null, ...rows));
}

function factoryCard(prop, annex) {
  const [x, y, width, height, description] = FACTORY_LABELS[prop.id] ?? [];
  const row = (label, value) => el('div', { class: 'factory-card-row' },
    el('span', { text: label }), el('i', { 'aria-hidden': 'true' }),
    el('span', { text: value == null ? 'Nestabilit' : ecu(value) }));
  // Decupajul emblemei din planșa de referință de 1280 × 876.
  const emblem = prop.national ? nationalEmblem(prop) : el('span', { class: 'factory-card-emblem', style: {
    aspectRatio: `${width} / ${height}`,
    backgroundSize: `${128000 / width}% ${87600 / height}%`,
    backgroundPosition: `${100 * (x - width / 2) / (1280 - width)}% ${100 * (y - height / 2) / (876 - height)}%`,
  } });
  return el('article', { class: 'factory-card' + (annex ? ' annex' : ''),
    'aria-label': annex ? `Anexa ${annex.index}: ${annex.name}` : `Titlu de proprietate: ${prop.name}` },
    el('div', { class: 'factory-card-seal' }, emblem),
    el('div', { class: 'factory-card-print' },
      el('strong', { text: prop.name }),
      el('span', { text: description ?? (annex ? `Anexa ${annex.index} din ${prop.annexes.length}` : `${prop.annexes.length} anexe`) }),
      prop.national ? nationalCardTable(prop, annex) : el('div', { class: 'factory-card-values' }, ...(annex ? [
        row(annex.name, annex.price), row('Profit după acțiune', annex.profit),
      ] : [
        row('Valoarea acțiunii', prop.titlePrice),
        ...prop.annexes.map((a) => row(a.name, a.price)),
        row('Taxă după acțiune', prop.titleTax),
      ])),
    ));
}
