// Reparațiile P0 online: identitatea expeditorului, intenții aplicate o singură dată,
// gazda deconectată și versiunea snapshot-ului.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../js/game/game.js';
import { OnlineController } from '../js/online/controller.js';
import { EV, IntentCodec, RoomRole, SnapshotCodec, SNAPSHOT_VERSION } from '../js/online/protocol.js';
import { MemoryDb, MemoryBackend, drawInSeatOrder } from './memoryBackend.mjs';
import { loadRealCatalog } from './helpers.mjs';

const catalog = loadRealCatalog();
const code = 'ABCD';
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

async function table({ guests = 1, hostGraceMs = 0 } = {}) {
  const db = new MemoryDb();
  const client = () => new OnlineController(new MemoryBackend(db), new Game(catalog, { botDie: () => 1 }),
    { newCode: () => code, hostDie: () => 3, hostGraceMs });
  const host = client();
  await host.createRoom('Ana', 'ROSU');
  const others = [];
  for (const color of ['ALBASTRU', 'VERDE'].slice(0, guests)) {
    const g = client();
    await g.joinRoom(code, `Oaspete ${others.length + 1}`, color);
    others.push(g);
  }
  await host.startMatch();
  drawInSeatOrder(host);
  return { db, host, guests: others };
}

test('locul ține uid-ul contului care l-a ocupat', async () => {
  const { host, guests: [guest] } = await table();
  assert.equal(host.info.players[0].uid, host.backend.uid);
  assert.equal(host.info.players[1].uid, guest.backend.uid);
});

test('gazda respinge intenția trimisă în numele altui jucător', async () => {
  const { host, guests: [real, impostor] } = await table({ guests: 2 });
  host.game.currentIndex = 1;   // la rând: p1 (real)
  const roll = IntentCodec.encode({ t: EV.ROLL, playerId: 'p1', value: 6 });
  const start = host.game.game.players[1].position;

  impostor.backend.sendIntent(code, roll);   // p2 trimite ca p1
  assert.equal(host.game.game.players[1].position, start, 'impostorul nu mută pionul lui p1');
  assert.equal(host.onIntent(roll, null, null), false, 'fără expeditor: respins');

  real.backend.sendIntent(code, roll);
  assert.notEqual(host.game.game.players[1].position, start, 'proprietarul locului poate juca');
});

test('aceeași intenție relivrată nu se aplică de două ori, nici după predarea gazdei', async () => {
  const { db, host, guests: [guest, other] } = await table({ guests: 2 });
  host.game.currentIndex = 1;
  guest.backend.sendIntent(code, IntentCodec.encode({ t: EV.ROLL, playerId: 'p1', value: 6 }));
  const [key] = host.appliedIntents;
  assert.ok(key);
  assert.deepEqual(SnapshotCodec.decode(db.room(code).state).appliedIntents, [key], 'cheia pleacă odată cu starea');

  const redelivered = () => host.onIntent(IntentCodec.encode({ t: EV.END, playerId: 'p1' }), key, guest.backend.uid);
  host.game.turnAwaitingEnd = true;
  assert.equal(redelivered(), false, 'aceeași cheie: ignorată la aceeași gazdă');

  db.disconnect(code, 'p0');   // gazda pică; p1 preia camera cu starea publicată
  await tick();
  assert.equal(guest.isHost, true);
  assert.deepEqual(guest.appliedIntents, [key]);
  assert.equal(guest.onIntent(IntentCodec.encode({ t: EV.ROLL, playerId: 'p2', value: 6 }), key, other.backend.uid), false,
    'gazda nouă nu reaplică intenția deja aplicată de cea veche');
});

test('gazda deconectată e înlocuită de robot, iar camera continuă', async () => {
  const { db, host, guests: [guest] } = await table();
  db.disconnect(code, 'p0');
  await tick();
  assert.equal(guest.isHost, true);
  assert.equal(guest.info.hostId, 'p1');
  assert.equal(guest.info.players[0].role, RoomRole.BOT);
  assert.equal(guest.game.game.players[0].isBot, true);
  assert.equal(guest.game.hasBotAction, true, 'robotul joacă tura fostei gazde');
  await tick();
  assert.equal(host.isInRoom, false, 'fosta gazdă nu mai rulează jocul pe locul robotului');
  assert.match(host.error, /preluat de un robot/);
});

test('gazda care revine în perioada de grație își păstrează locul', async () => {
  const { db, host, guests: [guest] } = await table({ hostGraceMs: 40 });
  db.disconnect(code, 'p0');
  await tick(5);
  host.backend.trackPresence(code, 'p0');   // reconectare
  await tick(60);
  assert.equal(guest.isHost, false);
  assert.equal(host.isHost, true);
  assert.equal(guest.hostTimer, null);
});

test('snapshot v3: versiune explicită, cu fallback la 1 pentru salvările vechi', () => {
  const g = new Game(catalog);
  g.startGame([{ name: 'Ana', colorKey: 'ROSU' }, { name: 'Dan', colorKey: 'ALBASTRU' }], null, null, 1, 'national', false, false);
  g.game.stats = { national_1: { visits: { p1: 2 }, collected: 900 } };
  const json = SnapshotCodec.encode(g.snapshot());
  const raw = JSON.parse(json);
  assert.equal(raw.sv, SNAPSHOT_VERSION);
  assert.equal(SNAPSHOT_VERSION, 3);
  assert.deepEqual(raw.st, { national_1: { visits: { p1: 2 }, collected: 900 } });
  assert.equal(raw.ik, undefined, 'fără intenții aplicate, câmpul lipsește');
  const back = SnapshotCodec.decode(json);
  assert.deepEqual(back.state.stats, g.game.stats);
  assert.equal(back.schemaVersion, 3);
  const v2 = SnapshotCodec.decode(JSON.stringify({ ...raw, sv: 2 }));
  assert.equal(v2.schemaVersion, 2);
  assert.equal(v2.orderDraw, undefined);
  assert.deepEqual(v2.state, back.state);

  // salvare locală veche: fără sv
  delete raw.sv;
  const old = JSON.stringify(raw);
  assert.equal(SnapshotCodec.versionOf(old), 1);
  assert.equal(SnapshotCodec.decode(old).schemaVersion, 1);
  assert.deepEqual(SnapshotCodec.decode(old).state.stats, g.game.stats);
});

test('un client mai vechi decât starea nu preia rolul de gazdă', async () => {
  const { db, guests: [guest] } = await table();
  const room = db.room(code);
  room.state = JSON.stringify({ ...JSON.parse(room.state), sv: SNAPSHOT_VERSION + 1 });
  db.disconnect(code, 'p0');
  await tick(20);
  assert.equal(guest.isHost, false);
  assert.equal(guest.isInRoom, false, 'cedează locul (devine robot)');
  assert.match(guest.error, /versiune mai nouă/);
});
