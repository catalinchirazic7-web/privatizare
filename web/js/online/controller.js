// Sesiunea online a acestui dispozitiv: creează/intră într-o cameră și, odată pornit meciul,
// conectează Game la rețea. Port din OnlineController.kt.
//  - Gazda rulează motorul: primește intențiile, le aplică, apoi publică starea oficială.
//  - Oaspetele trimite doar intenții și afișează starea primită.

import { ROOM_MODES, RoomCode, RoomException, RoomRole, RoomRules, RoomStage, IntentCodec, SnapshotCodec, SNAPSHOT_VERSION } from './protocol.js';
import { applyEvent } from './events.js';
import { rollDie } from '../core/dice.js';

// Transformarea comună backend-urilor. undefined anulează tranzacția.
export function roomAfterLeave(room, playerId, finalState) {
  if (room === null) return null;
  const info = RoomRules.fromMap(room.info);
  const leaving = info?.players.find((p) => p.id === playerId && p.role !== RoomRole.BOT);
  if (!leaving) return undefined;

  const successor = info.players.find((p) => p.id !== playerId && p.role !== RoomRole.BOT);
  if (!successor) return null;
  const hostLeaving = info.hostId === playerId;
  const lobby = info.stage === RoomStage.LOBBY;
  const players = { ...room.info.players };
  if (lobby) delete players[playerId];
  else players[playerId] = { ...players[playerId], role: RoomRole.BOT };
  if (!hostLeaving) return { ...room, info: { ...room.info, players } };

  players[successor.id] = { ...players[successor.id], role: RoomRole.HOST };
  const next = { ...room, info: { ...room.info, players, hostId: successor.id } };
  if (lobby) return next;
  // Un oaspete poate cere ieșirea înainte să afle că tocmai a devenit gazdă.
  // În acel caz, nu a rulat motorul, deci starea din cameră rămâne cea oficială.
  const json = finalState ?? room.state;
  if (typeof json !== 'string') return undefined;
  try {
    const snapshot = JSON.parse(json);
    for (const player of snapshot.players) {
      if (players[player.id]?.role === RoomRole.BOT) player.bot = true;
    }
    return { ...next, state: JSON.stringify(snapshot) };
  } catch {
    return undefined;
  }
}

/** Gazda a dispărut din presence (pagină închisă, rețea pierdută): locul ei devine robot, ca la ieșire. */
export function roomAfterHostLost(room, hostId) {
  if (room === null) return null;
  if (room.info?.hostId !== hostId || room.presence?.[hostId]) return undefined;
  return roomAfterLeave(room, hostId, null);
}

// Câte chei de intenții aplicate păstrăm în stare (o predare de gazdă poate relivra intențiile recente).
const APPLIED_INTENTS_KEPT = 64;

export function roomWithState(room, hostId, json, startingPlayers) {
  if (room === null) return null;
  const info = RoomRules.fromMap(room.info);
  if (!info || info.hostId !== hostId) return undefined;
  if (startingPlayers) {
    if (info.stage !== RoomStage.LOBBY || JSON.stringify(info.players) !== JSON.stringify(startingPlayers)) return undefined;
    return { ...room, info: { ...room.info, stage: RoomStage.PLAYING }, state: json };
  }
  if (info.stage !== RoomStage.PLAYING) return undefined;
  return { ...room, state: json };
}

export class OnlineController {
  /**
   * @param {object} backend  FirebaseRoomBackend sau un backend în memorie (teste)
   * @param {import('../game/game.js').Game} game
   */
  constructor(backend, game, { hostDie = () => rollDie(), newCode = () => RoomCode.generate(), boardLayout = 'new', hostGraceMs = 15000 } = {}) {
    this.backend = backend;
    this.hostGraceMs = hostGraceMs;   // cât așteaptă oaspeții revenirea gazdei deconectate
    this.appliedIntents = [];
    this.hostTimer = null;
    this.hostTimerFor = null;
    this.game = game;
    this.hostDie = hostDie;
    this.newCode = newCode;
    this.boardLayout = boardLayout;
    this.marea = false;   // camera curentă are cheia Marea (MP-); se află la creare sau la intrare

    this.code = null;
    this.me = null;
    this.info = null;
    this.error = null;
    this.busy = false;
    this.inGame = false;
    this.takenColors = new Set();

    this.closers = [];
    this.lastPublished = null;
    this.peekedCode = null;
    this.unsubGame = null;
    this.unsubIntents = null;
    this.starting = false;
    this.leaving = false;
    this.listeners = new Set();
    // Închiderea paginii: oaspeții află imediat, fără să aștepte onDisconnect de pe server.
    const gone = () => {
      if (this.isInRoom && !this.leaving) this.backend.markAbsent?.(this.roomKey(this.code), this.me.id);
    };
    globalThis.addEventListener?.('pagehide', gone);
    globalThis.addEventListener?.('beforeunload', gone);
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of [...this.listeners]) fn(this);
  }

  get isHost() {
    return this.me?.role === RoomRole.HOST;
  }

  get isInRoom() {
    return this.code !== null && this.me !== null;
  }

  /** Codurile afișate rămân scurte. Cheile Marea sunt separate de camerele compatibile Android. */
  roomKey(code) {
    return this.national ? `PN-${code}` : this.marea ? `MP-${code}` : code;
  }

  /** Caută camera după cod: întâi cheia obișnuită, apoi cea Marea. Null dacă nu există. */
  async findRoom(code) {
    if (this.boardLayout === 'national') {
      const info = await this.backend.peekInfo(`PN-${code}`);
      return info ? { national: true, info } : null;
    }
    const plain = await this.backend.peekInfo(code);
    if (plain) return { marea: false, info: plain };
    const marea = await this.backend.peekInfo(`MP-${code}`);
    if (marea) return { marea: true, info: marea };
    const info = await this.backend.peekInfo(`PN-${code}`);
    return info ? { national: true, info } : null;
  }

  /** Apelat după un timp fără răspuns: oprește așteptarea și explică posibila cauză. */
  timeoutIfBusy() {
    if (!this.busy) return;
    this.busy = false;
    this.error =
      'Baza de date nu răspunde. Verifică internetul și că Realtime Database este activă ' +
      '(regiunea ei trebuie să fie cea din config.js).';
    this.emit();
  }

  /** Apelat când se schimbă codul scris: culorile deja luate se dezactivează. */
  peekRoom(rawCode) {
    const c = rawCode.trim().toUpperCase();
    if (!RoomCode.isValid(c)) {
      this.peekedCode = null;
      this.takenColors = new Set();
      this.emit();
      return;
    }
    this.peekedCode = c;
    this.findRoom(c).then((found) => {
      if (this.peekedCode !== c) return;
      this.takenColors = new Set((found?.info.players ?? []).map((p) => p.color));
      this.emit();
    });
  }

  clearError() {
    this.error = null;
    this.emit();
  }

  createRoom(name, color, mode = ROOM_MODES[this.boardLayout] ? this.boardLayout : 'classic', piece) {
    if (this.busy || this.leaving) return;
    this.busy = true;
    this.error = null;
    this.emit();
    return this.tryCreate(name.trim(), color, mode, 5, piece);
  }

  async tryCreate(name, color, mode, attemptsLeft, piece) {
    const c = this.newCode();
    this.marea = mode === 'marea';
    this.national = ROOM_MODES[mode]?.layout === 'national';
    try {
      const player = await this.backend.createRoom(this.roomKey(c), name, color, mode, piece);
      this.code = c;
      this.me = player;
      this.busy = false;
      this.listenInfo(c);
      this.emit();
    } catch (e) {
      if (/deja folosit/.test(e.message) && attemptsLeft > 1) return this.tryCreate(name, color, mode, attemptsLeft - 1, piece);
      else this.fail(e);
    }
  }

  async joinRoom(rawCode, name, color, piece) {
    if (this.busy || this.leaving) return;
    const c = rawCode.trim().toUpperCase();
    if (!RoomCode.isValid(c)) {
      this.error = 'Codul are 4 caractere (litere și cifre).';
      this.emit();
      return;
    }
    this.busy = true;
    this.error = null;
    this.emit();
    try {
      const found = await this.findRoom(c);
      this.marea = !!found?.marea;
      this.national = !!found?.national;
      const player = await this.backend.joinRoom(this.roomKey(c), name.trim(), color, piece);
      this.code = c;
      this.me = player;
      this.busy = false;
      this.listenInfo(c);
      this.emit();
    } catch (e) {
      this.fail(e);
    }
  }

  addBot() {
    const c = this.code;
    if (!c || !this.isHost || this.starting) return;
    this.backend.addBot(this.roomKey(c), this.me.id).catch((e) => {
      this.error = e.message;
      this.emit();
    });
  }

  /** Gazda pornește meciul: locurile din cameră devin jucătorii partidei. */
  startMatch() {
    const c = this.code;
    const room = this.info;
    if (!c || !room || !this.isHost || this.starting || room.stage !== RoomStage.LOBBY || !RoomRules.canStart(room)) return;
    const setup = room.players.map((p) => ({ id: p.id, name: p.name, colorKey: p.color, piece: p.piece, isBot: p.role === RoomRole.BOT }));
    const mode = ROOM_MODES[room.mode];
    this.game.startGame(setup, null, null, mode.dice, mode.layout, mode.rapid, this.marketEnabled ?? true, { drawOrder: true });
    this.game.enterOnlineHost(this.me.id);
    this.starting = true;
    this.appliedIntents = [];
    this.lastPublished = this.encodeState(this.game.snapshot());
    const id = this.me.id;
    return this.backend.publishState(this.roomKey(c), this.lastPublished, id, room.players).then((committed) => {
      if (!committed) throw new RoomException('Camera s-a schimbat. Încearcă din nou.');
    }).catch((e) => {
      if (this.code !== c || this.me?.id !== id || !this.starting) return;
      this.starting = false;
      this.lastPublished = null;
      this.game.leaveOnline();
      this.fail(e);
    });
  }

  /** Gazda: publică starea oficială doar dacă s-a schimbat. */
  publishNow() {
    const c = this.code;
    if (!c || !this.isHost || !this.inGame || this.leaving) return;
    const snap = this.game.snapshot();
    if (!snap) return;
    const json = this.encodeState(snap);
    if (json === this.lastPublished) return;
    this.lastPublished = json;
    this.backend.publishState(this.roomKey(c), json, this.me.id).catch((e) => {
      if (this.code === c && this.lastPublished === json) this.lastPublished = null;
      console.error('Publicare eșuată', e);
    });
  }

  /** Starea publicată: snapshot-ul jocului plus cheile intențiilor deja aplicate (pentru gazda următoare). */
  encodeState(snap) {
    return SnapshotCodec.encode({ ...snap, appliedIntents: this.appliedIntents });
  }

  /**
   * Gazda aplică o intenție doar dacă expeditorul (uid-ul contului anonim) ocupă locul pentru care acționează
   * și doar o dată pe cheie, chiar dacă baza de date o relivrează după o predare de gazdă.
   */
  onIntent(json, key = null, uid = null) {
    if (!this.isHost || this.leaving) return false;
    if (key !== null) {
      if (this.appliedIntents.includes(key)) return false;
      // reținută înainte de aplicare: publicarea declanșată de aplicare o include
      this.appliedIntents = [...this.appliedIntents, key].slice(-APPLIED_INTENTS_KEPT);
    }
    const event = IntentCodec.decode(json);
    if (!event) return false;
    const seat = this.info?.players.find((p) => p.id === event.playerId && p.role === RoomRole.GUEST);
    if (!seat?.uid || seat.uid !== uid) {
      console.warn(`Intenție respinsă: ${uid ?? 'expeditor necunoscut'} nu ocupă locul ${event.playerId}`);
      return false;
    }
    return applyEvent(this.game, event, () => this.hostDie());
  }

  /** Oaspete: dacă gazda lipsește din presence mai mult de hostGraceMs, încearcă să preia camera. */
  watchHost(room, seat, presence) {
    const hostId = room?.hostId;
    const lost = !!seat && seat.role === RoomRole.GUEST && !!presence && hostId !== seat.id && !presence[hostId];
    if (!lost) {
      clearTimeout(this.hostTimer);
      this.hostTimer = null;
      this.hostTimerFor = null;
      return;
    }
    if (this.hostTimer && this.hostTimerFor === hostId) return;
    clearTimeout(this.hostTimer);
    this.hostTimerFor = hostId;
    const c = this.code;
    this.hostTimer = setTimeout(() => {
      this.hostTimer = null;
      this.hostTimerFor = null;
      if (this.code !== c || this.leaving) return;
      this.backend.takeOverHost(this.roomKey(c), hostId).catch((e) => console.error('Preluarea gazdei a eșuat', e));
    }, this.hostGraceMs);
    this.hostTimer.unref?.();
  }

  listenInfo(c) {
    let infoKey;
    let appliedState;
    const presence = this.backend.trackPresence?.(this.roomKey(c), this.me.id);
    if (presence) this.closers.push(presence);
    this.closers.push(
      this.backend.listenInfo(this.roomKey(c), (room, json, online) => {
        if (this.code !== c || this.leaving) return;
        const nextInfoKey = JSON.stringify(room);
        const changed = infoKey !== nextInfoKey;
        infoKey = nextInfoKey;
        this.info = room;
        const seat = room?.players.find((p) => p.id === this.me.id);
        this.watchHost(room, seat, online);
        if (seat?.role === RoomRole.BOT && this.inGame && this.me.role !== RoomRole.BOT) {
          // am lipsit prea mult (deconectare): locul a fost dat unui robot, deci nu mai jucăm pe el
          this.leave().finally(() => {
            this.error = 'Conexiunea s-a pierdut prea mult timp: locul tău a fost preluat de un robot.';
            this.emit();
          });
          return;
        }
        if (!seat || seat.role === RoomRole.BOT) {
          if (changed) this.emit();
          return;
        }
        if (room.stage !== RoomStage.PLAYING) {
          this.me = seat;
          if (changed) this.emit();
          return;
        }

        if (room.hostId === seat.id) {
          if (!this.inGame || !this.isHost) {
            if (typeof json !== 'string') return;
            // Gazda nouă încarcă starea din aceeași citire ca schimbarea de rol.
            if (!this.starting) {
              if (this.refuseNewerState(json)) return;
              const snap = this.applyState(json);
              if (!snap) return;
              this.appliedIntents = snap.appliedIntents ?? [];
            }
            this.me = seat;
            this.inGame = true;
            this.starting = false;
            this.syncBots();
            this.game.enterOnlineHost(seat.id);
            this.unsubGame = this.game.onChange(() => this.publishNow());
            this.publishNow();
            this.unsubIntents = this.backend.listenIntents(this.roomKey(c), (intent, key, uid) => this.onIntent(intent, key, uid), seat.id);
            this.emit();
          } else if (changed) {
            this.syncBots();
            this.emit();
          }
          return;
        }

        if (!this.inGame) {
          if (typeof json !== 'string' || !this.applyState(json)) return;
          appliedState = json;
          this.me = seat;
          this.game.enterOnlineGuest(seat.id, (event) => this.backend.sendIntent(this.roomKey(c), IntentCodec.encode(event)));
          this.inGame = true;
          this.emit();
        } else if (json !== appliedState && typeof json === 'string' && this.applyState(json)) {
          appliedState = json;
        }
      }),
    );
  }

  /** Snapshot-ul aplicat, sau null dacă e stricat. */
  applyState(json) {
    try {
      const snap = SnapshotCodec.decode(json);
      this.game.applySnapshot(snap);
      return snap;
    } catch (e) {
      console.error('Stare invalidă de la gazdă', e);
      return null;
    }
  }

  /**
   * Un client mai vechi decât starea nu devine gazdă: ar republica-o fără câmpurile pe care nu le cunoaște.
   * Cedează locul (devine robot), iar camera trece la următorul jucător.
   */
  refuseNewerState(json) {
    let version;
    try {
      version = SnapshotCodec.versionOf(json);
    } catch {
      return false;   // starea stricată e tratată de applyState
    }
    if (version <= SNAPSHOT_VERSION) return false;
    this.leave().finally(() => {
      this.error = 'Partida folosește o versiune mai nouă a jocului. Reîncarcă pagina ca să joci online.';
      this.emit();
    });
    return true;
  }

  syncBots() {
    const botIds = this.info.players.filter((p) => p.role === RoomRole.BOT).map((p) => p.id);
    if (botIds.length) this.game.replaceOnlinePlayersWithBots(botIds);
  }

  async leave() {
    if (!this.isInRoom || this.leaving) return;
    const { code, me } = this;
    this.leaving = true;
    this.error = null;
    const snap = this.isHost && (this.inGame || this.starting) ? this.game.snapshot() : null;
    const finalState = snap ? SnapshotCodec.encode(snap) : null;

    this.unsubIntents?.();
    this.unsubIntents = null;
    clearTimeout(this.hostTimer);
    this.hostTimer = null;
    this.hostTimerFor = null;
    this.closers.forEach((close) => {
      try {
        if (typeof close === 'function') close();
      } catch {
        /* ignorat: conexiunea se închide oricum */
      }
    });
    this.closers = [];
    if (this.unsubGame) this.unsubGame();
    this.unsubGame = null;
    this.game.leaveOnline();
    this.code = null;
    this.me = null;
    this.info = null;
    this.inGame = false;
    this.starting = false;
    this.busy = false;
    this.lastPublished = null;
    this.emit();
    try {
      await this.backend.leaveRoom(this.roomKey(code), me.id, finalState);
    } catch (e) {
      this.error = e.message || 'Ieșirea din cameră nu a fost confirmată.';
    } finally {
      this.leaving = false;
      this.emit();
    }
  }

  fail(e) {
    this.busy = false;
    this.error = e.message || 'Eroare necunoscută.';
    this.emit();
  }
}
