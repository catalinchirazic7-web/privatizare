// Backend în memorie cu aceeași interfață ca FirebaseRoomBackend (fără rețea), pentru teste.
import { RoomException, RoomRole, RoomRules, RoomStage } from '../js/online/protocol.js';
import { roomAfterHostLost, roomAfterLeave, roomWithState } from '../js/online/controller.js';

let uids = 0;

export class MemoryDb {
  constructor() {
    this.rooms = new Map();      // code -> { info, state, intents: [] }
    this.subs = new Map();       // `${kind}:${code}` -> Set<fn>
    this.intentSeq = 0;
  }

  room(code) {
    if (!this.rooms.has(code)) this.rooms.set(code, { info: null, state: null, intents: [], presence: {} });
    return this.rooms.get(code);
  }

  subscribe(key, fn) {
    if (!this.subs.has(key)) this.subs.set(key, new Set());
    this.subs.get(key).add(fn);
    return () => this.subs.get(key)?.delete(fn);
  }

  fire(key) {
    for (const fn of [...(this.subs.get(key) ?? [])]) fn();
  }

  /** Simulează pierderea conexiunii unui loc: serverul îi șterge prezența (onDisconnect). */
  disconnect(code, seatId) {
    const r = this.rooms.get(code);
    if (!r?.presence?.[seatId]) return;
    r.presence = { ...r.presence };
    delete r.presence[seatId];
    this.fire(`info:${code}`);
  }
}

export class MemoryBackend {
  constructor(db, uid = `uid-${++uids}`) {
    this.db = db;
    this.uid = uid;   // contul anonim Firebase al dispozitivului
  }

  async createRoom(code, hostName, hostColor, mode = 'classic') {
    const r = this.db.room(code);
    if (r.info !== null) throw new RoomException(`Codul ${code} este deja folosit.`);
    const host = { id: 'p0', name: hostName, color: hostColor, role: RoomRole.HOST, uid: this.uid };
    r.info = RoomRules.toMap({ stage: RoomStage.LOBBY, hostId: 'p0', players: [host], mode });
    this.db.fire(`info:${code}`);
    return host;
  }

  async joinRoom(code, name, color) {
    const r = this.db.room(code);
    const info = RoomRules.fromMap(r.info);
    const err = RoomRules.joinError(info, color);
    if (err) throw new RoomException(err);
    const seat = RoomRules.freeSeat(info.players);
    const me = { id: seat, name, color, role: RoomRole.GUEST, uid: this.uid };
    r.info = RoomRules.toMap({ ...info, players: [...info.players, me] });
    this.db.fire(`info:${code}`);
    return me;
  }

  async addBot(code, hostId) {
    const r = this.db.room(code);
    const info = RoomRules.fromMap(r.info);
    if (!info || info.stage !== RoomStage.LOBBY || (hostId && info.hostId !== hostId)) {
      throw new RoomException('Nu se mai poate adăuga un robot (masa e plină).');
    }
    const seat = RoomRules.freeSeat(info.players);
    const color = RoomRules.freeColor(info.players);
    if (!seat || !color) throw new RoomException('Nu se mai poate adăuga un robot (masa e plină).');
    const bots = info.players.filter((p) => p.role === RoomRole.BOT).length;
    r.info = RoomRules.toMap({ ...info, players: [...info.players, { id: seat, name: `Robot ${bots + 1}`, color, role: RoomRole.BOT }] });
    this.db.fire(`info:${code}`);
  }

  async leaveRoom(code, playerId, finalState) {
    const room = this.db.rooms.get(code) ?? null;
    const next = roomAfterLeave(room, playerId, finalState);
    if (next === undefined) {
      if (RoomRules.fromMap(room.info)?.players.some((p) => p.id === playerId && p.role !== RoomRole.BOT)) {
        throw new RoomException('Ieșirea din cameră nu a fost confirmată.');
      }
      return;
    }
    if (next === null) this.db.rooms.delete(code);
    else Object.assign(room, next);
    this.db.fire(`info:${code}`);
  }

  async peekInfo(code) {
    return RoomRules.fromMap(this.db.room(code).info);
  }

  listenInfo(code, cb) {
    const key = `info:${code}`;
    const fn = () => {
      const room = this.db.rooms.get(code);
      cb(RoomRules.fromMap(room?.info), room?.state, room?.presence ?? {});
    };
    const off = this.db.subscribe(key, fn);
    fn();
    return off;
  }

  async publishState(code, json, hostId, startingPlayers) {
    const room = this.db.rooms.get(code) ?? null;
    const next = roomWithState(room, hostId, json, startingPlayers);
    if (!next) return false;
    Object.assign(room, next);
    this.db.fire(`info:${code}`);
    return true;
  }

  sendIntent(code, json) {
    this.db.room(code).intents.push({ key: `i${++this.db.intentSeq}`, uid: this.uid, json });
    this.db.fire(`intents:${code}`);
    return Promise.resolve();
  }

  trackPresence(code, seatId) {
    const r = this.db.room(code);
    r.presence = { ...r.presence, [seatId]: true };
    this.db.fire(`info:${code}`);
    return () => this.markAbsent(code, seatId);
  }

  markAbsent(code, seatId) {
    this.db.disconnect(code, seatId);
  }

  async takeOverHost(code, hostId) {
    const room = this.db.rooms.get(code) ?? null;
    const next = roomAfterHostLost(room, hostId);
    if (next === undefined) return false;
    if (next === null) this.db.rooms.delete(code);
    else Object.assign(room, next);
    this.db.fire(`info:${code}`);
    return true;
  }

  /** Livrează fiecare intenție o singură dată, în ordine (cheie, uid-ul expeditorului). */
  listenIntents(code, cb, hostId) {
    const r = this.db.room(code);
    const drain = () => {
      while (r.info?.hostId === hostId && r.intents.length) {
        const { json, key, uid } = r.intents.shift();
        cb(json, key, uid);
      }
    };
    const off = this.db.subscribe(`intents:${code}`, drain);
    drain();
    return off;
  }
}

// Pentru scenariile care pornesc de la prima mutare a gazdei, rezolvăm
// tragerea prin motor, cu rezultate distincte în ordinea locurilor.
export function drawInSeatOrder(host) {
  host.game.game.players.forEach((_, i) => host.game.rollForOrder(6 - i));
  if (!host.game.finishOrder()) throw new Error('Nu s-a stabilit ordinea de joc');
}
