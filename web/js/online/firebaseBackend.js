// Backend Firebase Realtime Database (SDK web, modular). Structura e identică cu aplicația Android:
//  - rooms/{cod}/info    : stadiul camerei, gazda, locurile (nume, culoare, rol)
//  - rooms/{cod}/state   : starea oficială a jocului (JSON), scrisă doar de gazdă
//  - rooms/{cod}/intents : coada de intenții {uid, json} trimise de oaspeți, ștearsă de gazdă după livrare
//  - rooms/{cod}/presence: locurile conectate acum (onDisconnect le șterge când se pierde conexiunea)
// Fiecare dispozitiv intră cu un cont anonim Firebase; uid-ul lui stă pe loc și în fiecare intenție.
// SDK-ul se încarcă doar când intri în jocul online.

import { initializeApp } from 'https://cdn.jsdelivr.net/npm/@firebase/app@0.10.3/+esm';   // aceeași instanță ca @firebase/database@1.0.5
import {
  getDatabase, ref, get, push, set, remove, onValue, onChildAdded, onDisconnect, runTransaction,
} from 'https://cdn.jsdelivr.net/npm/firebase@10.12.2/database/+esm';
import { getAuth, signInAnonymously } from 'https://cdn.jsdelivr.net/npm/@firebase/auth@1.7.3/+esm';   // tot @firebase/app@0.10.3
import { FIREBASE_CONFIG, ONLINE_DATABASE_URL } from '../config.js';
import { RoomException, RoomRole, RoomRules, RoomStage } from './protocol.js';
import { roomAfterHostLost, roomAfterLeave, roomWithState } from './controller.js';

let backend;

export class FirebaseRoomBackend {
  constructor(db, auth) {
    this.db = db;
    this.auth = auth;
    this.uid = null;
    this.user = null;
  }

  /** Inițializează aplicația Firebase și baza de date din regiunea configurată. */
  static connect() {
    if (backend) return backend;
    const app = initializeApp(FIREBASE_CONFIG, 'privatizare-web');
    backend = new FirebaseRoomBackend(getDatabase(app, ONLINE_DATABASE_URL), getAuth(app));
    return backend;
  }

  /** Contul anonim al dispozitivului; regulile bazei de date îl cer la orice citire și scriere. */
  ensureUser() {
    this.user ??= signInAnonymously(this.auth).then((cred) => (this.uid = cred.user.uid)).catch((e) => {
      this.user = null;
      console.error('Autentificare anonimă eșuată', e);
      throw new RoomException('Autentificarea online a eșuat. În Firebase trebuie activat Authentication → Anonymous.');
    });
    return this.user;
  }

  room(code) {
    return ref(this.db, `rooms/${code}`);
  }

  infoRef(code) {
    return ref(this.db, `rooms/${code}/info`);
  }

  /** Creează camera; gazda e pe locul p0. Eșuează dacă există deja. */
  async createRoom(code, hostName, hostColor, mode = 'classic', piece) {
    const uid = await this.ensureUser();
    const host = { id: 'p0', name: hostName, color: hostColor, piece, role: RoomRole.HOST, uid };
    const info = { stage: RoomStage.LOBBY, hostId: 'p0', players: [host], mode };
    const res = await runTransaction(this.infoRef(code), (cur) => {
      if (cur !== null) return undefined;      // abort: codul există deja
      return RoomRules.toMap(info);
    });
    if (!res.committed) throw new RoomException(`Codul ${code} este deja folosit.`);
    return host;
  }

  /** Ocupă primul loc liber. Eșuează dacă camera lipsește, e plină, a pornit sau culoarea e luată. */
  async joinRoom(code, name, color, piece) {
    const uid = await this.ensureUser();
    let joined = null;
    const res = await runTransaction(this.infoRef(code), (cur) => {
      joined = null;
      // Prima rulare vine cu cache-ul local gol: returnăm null ca serverul să trimită valoarea reală.
      if (cur === null) return null;
      const info = RoomRules.fromMap(cur);
      if (!info) return undefined;
      if (RoomRules.joinError(info, color) !== null) return undefined;
      const seat = RoomRules.freeSeat(info.players);
      if (!seat) return undefined;
      joined = { id: seat, name, color, piece, role: RoomRole.GUEST, uid };
      return RoomRules.toMap({ ...info, players: [...info.players, joined] });
    });
    if (res.committed && joined) return joined;
    const info = RoomRules.fromMap(res.snapshot?.val());
    throw new RoomException(RoomRules.joinError(info, color) ?? 'Nu se poate intra în cameră.');
  }

  /** Gazda adaugă un robot pe primul loc liber, cu prima culoare liberă. */
  async addBot(code, hostId) {
    const res = await runTransaction(this.infoRef(code), (cur) => {
      if (cur === null) return null;
      const info = RoomRules.fromMap(cur);
      if (!info || info.stage !== RoomStage.LOBBY || (hostId && info.hostId !== hostId)) return undefined;
      const seat = RoomRules.freeSeat(info.players);
      const color = RoomRules.freeColor(info.players);
      if (!seat || !color) return undefined;
      const bots = info.players.filter((p) => p.role === RoomRole.BOT).length;
      const bot = { id: seat, name: `Robot ${bots + 1}`, color, role: RoomRole.BOT };
      return RoomRules.toMap({ ...info, players: [...info.players, bot] });
    });
    if (!res.committed) throw new RoomException('Nu se mai poate adăuga un robot (masa e plină).');
  }

  async leaveRoom(code, playerId, finalState) {
    const result = await runTransaction(this.room(code), (cur) =>
      roomAfterLeave(cur, playerId, finalState), { applyLocally: false });
    if (!result.committed && RoomRules.fromMap(result.snapshot.val()?.info)?.players.some(
      (p) => p.id === playerId && p.role !== RoomRole.BOT,
    )) throw new RoomException('Ieșirea din cameră nu a fost confirmată.');
  }

  async peekInfo(code) {
    try {
      await this.ensureUser();
      const snap = await get(this.infoRef(code));
      return RoomRules.fromMap(snap.val());
    } catch {
      return null;
    }
  }

  /** Rolurile și starea vin din aceeași citire, inclusiv la transferul gazdei. */
  listenInfo(code, onInfo) {
    return onValue(
      this.room(code),
      (snap) => onInfo(RoomRules.fromMap(snap.child('info').val()), snap.child('state').val(), snap.child('presence').val() ?? {}),
      () => onInfo(null),
    );
  }

  async publishState(code, json, hostId, startingPlayers) {
    const result = await runTransaction(this.room(code), (cur) =>
      roomWithState(cur, hostId, json, startingPlayers), { applyLocally: false });
    return result.committed && result.snapshot.exists();
  }

  sendIntent(code, json) {
    return push(ref(this.db, `rooms/${code}/intents`), { uid: this.uid, json });
  }

  /** Locul meu apare în presence cât timp sunt conectat; serverul îl șterge la deconectare. */
  trackPresence(code, seatId) {
    const mine = ref(this.db, `rooms/${code}/presence/${seatId}`);
    let active = true;
    let connected = false;
    let failed = false;   // o scriere refuzată nu se reîncearcă în buclă (doar la reconectare)
    const mark = () => onDisconnect(mine).remove().then(() => active && set(mine, true))
      .catch((e) => { failed = true; console.error('Prezență eșuată', e); });
    const offConnected = onValue(ref(this.db, '.info/connected'), (snap) => {
      connected = snap.val() === true;
      failed = false;
      if (connected && active) mark();
    });
    // dacă altcineva îmi șterge prezența cât sunt conectat, o pun la loc
    const offMine = onValue(mine, (snap) => { if (active && connected && !failed && snap.val() !== true) mark(); });
    return () => {
      active = false;
      offConnected();
      offMine();
      onDisconnect(mine).cancel().catch(() => {});
      remove(mine).catch(() => {});
    };
  }

  /** La închiderea paginii: nu mai aștepta onDisconnect de pe server. */
  markAbsent(code, seatId) {
    remove(ref(this.db, `rooms/${code}/presence/${seatId}`)).catch(() => {});
  }

  /** Un oaspete preia camera când gazda lipsește din presence. False dacă gazda a revenit între timp. */
  async takeOverHost(code, hostId) {
    const result = await runTransaction(this.room(code), (cur) => roomAfterHostLost(cur, hostId), { applyLocally: false });
    return result.committed;
  }

  /** Gazda primește fiecare intenție o singură dată; se șterge după livrare. */
  listenIntents(code, onIntent, hostId) {
    const intents = ref(this.db, `rooms/${code}/intents`);
    let listening = true;
    const close = onChildAdded(intents, (snap) => {
      if (!listening) return;
      const { uid, json } = snap.val() ?? {};
      try {
        if (typeof json === 'string') onIntent(json, snap.key, uid ?? null);
      } catch (e) {
        console.error('Intenție invalidă ignorată', e);
      }
      // O scriere directă aici ar anula tranzacțiile locale de pe cameră.
      runTransaction(this.room(code), (cur) => {
        if (cur === null) return null;
        const queued = cur.intents?.[snap.key];
        if (cur.info?.hostId !== hostId || queued?.json !== json || queued?.uid !== uid) return undefined;
        const rest = { ...cur.intents };
        delete rest[snap.key];
        return { ...cur, intents: rest };
      }, { applyLocally: false }).catch((e) => console.error('Confirmare intenție eșuată', e));
    });
    return () => {
      listening = false;
      close();
    };
  }
}
