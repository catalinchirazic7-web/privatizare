import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../js/game/game.js';
import { GameScreen } from '../js/game/gameScreen.js';
import { loadRealCatalog } from './helpers.mjs';

test('O proprietate completă predă rapid tura omului și a robotului după sosirea pionului', t => {
  let pending;
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => { pending = {callback, delay}; return 1; });
  t.mock.method(globalThis, 'clearTimeout', () => {});
  for (const isBot of [false, true]) {
    const g = new Game(loadRealCatalog());
    g.startGame([{name:'Ana', colorKey:'ROSU', isBot}, {name:'Dan', colorKey:'ALBASTRU'}]);
    const p = g.currentPlayer;
    const prop = Object.values(g.catalog.actions).find(a => a.annexes.length > 0);
    p.position = g.tileOf(prop.id);
    p.ownedProperties[prop.id] = prop.annexes.length;
    g.turnAwaitingEnd = true;
    const screen = Object.assign(Object.create(GameScreen.prototype), {active:true, game:g, pawnsBusy:true, die:{busy:false}});
    pending = null;
    screen.pump();
    assert.equal(pending, null);
    screen.pawnsBusy = false;
    screen.pump();
    assert.equal(pending.delay, 100);
    pending.callback();
    assert.notEqual(g.currentPlayer.id, p.id);
  }
});

test('orchestrarea automată lasă robotul să arunce între turele de odihnă', () => {
 const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
 let next = 0; const scheduled = new Map();
 globalThis.setTimeout = (fn) => { const id = ++next; scheduled.set(id, fn); return id; };
 globalThis.clearTimeout = id => scheduled.delete(id);
 try {
  const g = new Game(loadRealCatalog(), { botDie: () => 1, rng: () => .5 });
  g.startGame([{name:'Ana',colorKey:'ROSU'}, {name:'Robot',colorKey:'ALBASTRU',isBot:true}], null, null, 1, 'new', true);
  const screen = Object.create(GameScreen.prototype);
  Object.assign(screen,{active:true,game:g,pawnsBusy:false,die:{busy:false},rollHold:null,botKey:null,endKey:null,botTimer:null,endTimer:null});
  g.onChange(() => screen.pump());
  g.game.players[0].position = 28; g.roll(1);
  const seen = [];
  for (let i=0; i<40 && seen.length<2; i++) {
    const entry=scheduled.entries().next().value;
    assert.ok(entry, 'există o acțiune programată');
    scheduled.delete(entry[0]); entry[1]();
    if (g.currentPlayer.name==='Ana' && g.skipBanner && seen.length < 2 && !seen.includes(g.game.players[0].skipTurns)) {
      seen.push(g.game.players[0].skipTurns);
      assert.ok(g.rollNonce >= seen.length + 1, 'robotul a aruncat înaintea fiecărei ture de odihnă');
    }
  }
  assert.deepEqual(seen,[1,0]);
 } finally { globalThis.setTimeout=originalSet; globalThis.clearTimeout=originalClear; }
});
