import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bindMobileInstall } from '../js/ui/install.js';

function mobile({ userAgent = 'Android', standalone = false } = {}) {
  const timers = new Map();
  const win = Object.assign(new EventTarget(), {
    navigator: { userAgent },
    matchMedia: () => Object.assign(new EventTarget(), { matches: standalone }),
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
  });
  const help = { hidden: true };
  const button = Object.assign(new EventTarget(), { hidden: true, setAttribute() {} });
  const show = bindMobileInstall(win, button, help);
  return { win, show, button, help, timers };
}

test('instalarea apare 15 secunde de la afișarea meniului și nu reapare la sosirea unei oferte', () => {
  const { win, show, button, timers } = mobile();
  assert.equal(button.hidden, true);
  show();
  assert.equal(button.hidden, false);
  const [[hide, delay]] = timers;
  assert.equal(delay, 15000);
  hide();
  win.dispatchEvent(new Event('beforeinstallprompt'));
  assert.equal(button.hidden, true);
});

test('instalarea se cere numai la apăsare, o singură dată, inclusiv la atingere dublă', async () => {
  const { win, show, button, help } = mobile();
  let requests = 0;
  const offer = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt() { requests++; }, userChoice: Promise.resolve({ outcome: 'accepted' }),
  });
  win.dispatchEvent(offer);
  assert.ok(offer.defaultPrevented);
  show();
  assert.equal(requests, 0);
  button.dispatchEvent(new Event('click'));
  button.dispatchEvent(new Event('click'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.ok(button.hidden);
  assert.match(help.textContent, /pictograma/);
});

test('fără ofertă nativă, instrucțiunile apar la cerere pe Android și iPhone', () => {
  for (const [userAgent, pattern] of [['Android', /Instalează/], ['iPhone', /Safari/]]) {
    const { button, show, help } = mobile({ userAgent });
    show();
    assert.ok(help.hidden);
    button.dispatchEvent(new Event('click'));
    assert.match(help.textContent, pattern);
    button.dispatchEvent(new Event('click'));
    assert.ok(help.hidden);
  }
});

test('pictograma instalată și browserul de desktop nu oferă instalarea pe telefon', () => {
  for (const device of [{ standalone: true }, { userAgent: 'Windows' }]) {
    const { show, button, timers } = mobile(device);
    show?.();
    assert.ok(button.hidden);
    assert.equal(timers.size, 0);
  }
});

test('resursele cu versiune din meniul de instalare sunt disponibile și offline', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const sw = read('service-worker.js');
  const html = read('index.html');
  assert.match(html, /INSTALARE PE TELEFON/);
  for (const [, path] of html.matchAll(/(?:href|src)="((?:css|js)\/[^"]+)"/g)) {
    assert.ok(sw.includes("'./" + path + "'"), path);
  }
  assert.ok(sw.includes("'./js/ui/install.js'"));
});
