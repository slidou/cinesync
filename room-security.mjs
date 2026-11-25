// CinéSync phase 1A. No account, server, or secret in an HTTP query/path.
const enc = new TextEncoder();
const dec = new TextDecoder();
const KEY = /^[A-Za-z0-9_-]{87}$/;
const TOKEN = /^cs2\.([a-f0-9]{64})\.([A-Za-z0-9_-]{87})$/;
const MAX_CHANGES = 128;
export const APP_ID = 'cinesync-pair-v2';
export class AccessError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = code => { throw new AccessError(code); };
export function randomHex(bytes = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), n => n.toString(16).padStart(2, '0')).join('');
}
export function base64(bytes) {
  const data = new Uint8Array(bytes);
  let binary = '';
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unbase64(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]+$/.test(text)) fail('invalid-data');
  const bytes = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  if (base64(bytes) !== text) fail('invalid-data');
  return bytes;
}
export async function digest(value) {
  return base64(await crypto.subtle.digest('SHA-256', enc.encode(JSON.stringify(value))));
}
export function readLink(input, base) {
  if (typeof input !== 'string' || input.length > 4096) return {kind: 'invalid'};
  let token = input.trim();
  if (!token) return {kind: 'empty'};
  if (/^https?:\/\//i.test(token)) {
    try {
      const url = new URL(token);
      if (base) {
        const expected = new URL(base);
        if (url.origin !== expected.origin || url.pathname !== expected.pathname) return {kind: 'invalid'};
      }
      token = url.hash;
    } catch { return {kind: 'invalid'}; }
  }
  if (token.startsWith('#')) {
    const m = /^#salon=([^&?#]+)$/.exec(token);
    if (!m) return {kind: 'invalid'};
    token = m[1];
  }
  const m = TOKEN.exec(token);
  if (m) {
    try {
      if (unbase64(m[2]).length !== 65 || unbase64(m[2])[0] !== 4) return {kind: 'invalid'};
      return {kind: 'secure', token, secret: m[1], root: m[2]};
    } catch { return {kind: 'invalid'}; }
  }
  if (/^[A-Za-z0-9-]{3,16}$/.test(token)) return {kind: 'legacy'};
  return {kind: 'invalid'};
}
export function makeLink(base, token) {
  if (readLink(token).kind !== 'secure') fail('invalid-link');
  const url = new URL(base);
  url.search = ''; url.hash = 'salon=' + token;
  return url.href;
}
export async function newIdentity() {
  const pair = await crypto.subtle.generateKey({name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign', 'verify']);
  return {privateKey: pair.privateKey, publicKey: base64(await crypto.subtle.exportKey('raw', pair.publicKey))};
}
export async function publicKey(key) {
  if (typeof key !== 'string' || !KEY.test(key)) fail('invalid-key');
  try { return await crypto.subtle.importKey('raw', unbase64(key), {name: 'ECDSA', namedCurve: 'P-256'}, true, ['verify']); }
  catch { fail('invalid-key'); }
}
export async function sign(identity, value) {
  return base64(await crypto.subtle.sign({name: 'ECDSA', hash: 'SHA-256'}, identity.privateKey, enc.encode(JSON.stringify(value))));
}
export async function verify(key, signature, value) {
  if (typeof signature !== 'string' || signature.length !== 86) return false;
  try { return await crypto.subtle.verify({name: 'ECDSA', hash: 'SHA-256'}, await publicKey(key), unbase64(signature), enc.encode(JSON.stringify(value))); }
  catch { return false; }
}
export async function newRoom(identity) {
  return describeRoom('cs2.' + randomHex() + '.' + identity.publicKey);
}
export async function describeRoom(token) {
  const parsed = readLink(token);
  if (parsed.kind !== 'secure') fail('invalid-link');
  await publicKey(parsed.root);
  return {...parsed, id: await digest(['cinesync-room-v2', token])};
}
// An append-only chain anchors the two seats to the creator key in the link.
// A current member may replace the OTHER seat only. New keys cannot be reused.
export async function inspectJournal(room, journal) {
  if (!Array.isArray(journal) || journal.length > MAX_CHANGES) fail('invalid-roster');
  let head = await digest(['cinesync-genesis-v2', room.id, room.root]);
  const members = [room.root, null], used = new Set([room.root]);
  for (const event of journal) {
    if (!Array.isArray(event) || event.length !== 7) fail('invalid-roster');
    const [version, prev, actor, slot, key, nonce, signature] = event;
    if (version !== 1 || prev !== head || (slot !== 0 && slot !== 1) || actor !== members[1 - slot] || !actor ||
        typeof nonce !== 'string' || !/^[a-f0-9]{64}$/.test(nonce) || used.has(key)) fail('invalid-roster');
    await publicKey(key);
    if (!await verify(actor, signature, ['cinesync-seat-v2', room.id, event.slice(0, 6)])) fail('invalid-roster');
    members[slot] = key; used.add(key); head = await digest(event);
  }
  return {head, members, used};
}
export function mergeJournals(local, remote) {
  const short = local.length <= remote.length ? local : remote;
  const long = local.length <= remote.length ? remote : local;
  for (let i = 0; i < short.length; i++) if (JSON.stringify(short[i]) !== JSON.stringify(long[i])) fail('roster-conflict');
  return long;
}
export async function changeSeat(room, journal, identity, slot, key) {
  const state = await inspectJournal(room, journal);
  if (journal.length >= MAX_CHANGES) fail('roster-limit');
  if (state.members[1 - slot] !== identity.publicKey || state.used.has(key)) fail('replacement-denied');
  await publicKey(key);
  const event = [1, state.head, identity.publicKey, slot, key, randomHex()];
  event.push(await sign(identity, ['cinesync-seat-v2', room.id, event]));
  return [...journal, event];
}
export function deviceCode(identity) { return 'cs-device-v1.' + identity.publicKey; }
export async function readDeviceCode(code) {
  if (typeof code !== 'string' || !code.startsWith('cs-device-v1.')) fail('invalid-device');
  const key = code.slice(13);
  await publicKey(key);
  return key;
}
function fingerprint(description) {
  const matches = [...(description?.sdp || '').matchAll(/^a=fingerprint:sha-256 ([0-9a-f:]+)\r?$/gmi)].map(m => m[1].replace(/:/g, '').toLowerCase());
  if (!matches.length || matches.some(x => !/^[a-f0-9]{64}$/.test(x) || x !== matches[0])) fail('connection-binding');
  return matches[0];
}
function transcript(room, self, remote, pc) {
  if (!pc || self.peer === remote.peer) fail('connection-binding');
  const endpoints = [
    [self.peer, self.key, self.nonce, self.busy, fingerprint(pc.localDescription)],
    [remote.peer, remote.key, remote.nonce, remote.busy, fingerprint(pc.remoteDescription)]
  ].sort((a, b) => a[0] < b[0] ? -1 : 1);
  return ['cinesync-proof-v2', APP_ID, room.id, endpoints];
}
export class Admission {
  constructor({room, identity, selfId, journal = [], save, onError = () => {}}) {
    Object.assign(this, {room, identity, selfId, journal, save, onError});
    this.pending = null; this.active = null; this.authorized = new Set();
    this.writes = Promise.resolve();
  }
  release(id) {
    this.clearWatch(id);
    this.authorized.delete(id);
    if (this.pending === id) this.pending = null;
    if (this.active === id) this.active = null;
  }
  activate(id) {
    if (!this.authorized.has(id) || this.pending !== id || this.active) fail('not-admitted');
    this.active = id; this.pending = null; this.clearWatch(id);
  }
  clearWatch(id) {
    if (this.watch?.id !== id) return;
    clearInterval(this.watch.timer);
    this.watch.pc.removeEventListener('connectionstatechange', this.watch.check);
    this.watch = null;
  }
  watchPending(id, pc) {
    if (typeof pc?.addEventListener !== 'function') return;
    const check = () => {
      // Never release a still-connected transport merely because time elapsed.
      if (pc.connectionState === 'closed' || pc.connectionState === 'failed') this.release(id);
    };
    pc.addEventListener('connectionstatechange', check);
    const timer = setInterval(check, 500);
    timer.unref?.();
    this.watch = {id, pc, check, timer};
    check();
  }
  allows(id) { return this.active === id && this.authorized.has(id); }
  knowsSelf() {
    const members = [this.room.root, null];
    for (const event of this.journal) members[event[3]] = event[4];
    return members.includes(this.identity.publicKey);
  }
  async persist(journal) {
    const write = this.writes.then(async () => {
      const merged = mergeJournals(this.journal, journal);
      await this.save(merged);
      this.journal = merged;
      return merged;
    });
    this.writes = write.catch(() => {});
    return write;
  }
  async handshake(id, send, receive, _initiator, pc) {
    let reserved = false;
    let selfRejected = false;
    let remoteMember = false;
    const take = async type => {
      const {data} = await receive();
      if (data?.type === 'denied') {
        await send({type: 'denied-ack'});
        const error = new AccessError(['room-full', 'not-authorized', 'roster-conflict', 'replaced'].includes(data.code) ? data.code : 'not-authorized');
        error.remoteDenied = true;
        throw error;
      }
      if (!data || data.type !== type) fail('invalid-proof');
      return data;
    };
    try {
      // Authenticate before treating a refusal as authoritative. In particular,
      // two simultaneous guests must not cancel each other's owner handshake.
      const hello = {type: 'hello', v: 2, peer: this.selfId, key: this.identity.publicKey, nonce: randomHex(), busy: !!(this.active || this.pending), journal: this.journal};
      await send(hello);
      const remote = await take('hello');
      if (remote.v !== 2 || remote.peer !== id || typeof remote.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(remote.nonce) || typeof remote.busy !== 'boolean' || remote.key === hello.key) fail('invalid-proof');
      await publicKey(remote.key);
      const proof = transcript(this.room, hello, remote, pc);
      await send({type: 'proof', signature: await sign(this.identity, proof)});
      const answer = await take('proof');
      if (!await verify(remote.key, answer.signature, proof)) fail('invalid-proof');
      await inspectJournal(this.room, remote.journal);
      let journal = mergeJournals(this.journal, remote.journal);
      let state = await inspectJournal(this.room, journal);
      remoteMember = state.members.includes(remote.key);
      const firstGuest = !journal.length && remote.key === this.room.root && hello.key !== this.room.root;
      if (!state.members.includes(hello.key) && !firstGuest) {
        if (!journal.length) fail('owner-required');
        selfRejected = true;
        await this.persist(journal);
        fail(state.used.has(hello.key) ? 'replaced' : (remote.busy && remoteMember ? 'room-full' : 'not-authorized'));
      }
      if (this.active || this.pending) fail('room-full');
      // Reserve synchronously, BEFORE signing/writing/admitting either contender.
      this.pending = id; reserved = true;
      this.watchPending(id, pc);
      if (state.members[0] === hello.key && state.members[1] === null) {
        journal = await changeSeat(this.room, journal, this.identity, 1, remote.key);
      } else if (!state.members.includes(remote.key)) fail(state.used.has(remote.key) ? 'replaced' : 'not-authorized');
      journal = await this.persist(journal);
      await send({type: 'seat', journal});
      const seat = await take('seat');
      await inspectJournal(this.room, seat.journal);
      journal = mergeJournals(this.journal, seat.journal);
      state = await inspectJournal(this.room, journal);
      if (!state.members.includes(hello.key) || !state.members.includes(remote.key) || state.members.includes(null)) fail('not-authorized');
      journal = await this.persist(journal);
      state = await inspectJournal(this.room, journal);
      if (!state.members.includes(hello.key) || !state.members.includes(remote.key)) fail('not-authorized');
      const confirmation = ['cinesync-ready-v2', await digest(proof), state.head];
      await send({type: 'ready', signature: await sign(this.identity, confirmation)});
      const ready = await take('ready');
      if (!await verify(remote.key, ready.signature, confirmation) || this.pending !== id) fail('invalid-proof');
      this.authorized.add(id);
    } catch (error) {
      if (reserved) this.release(id);
      const code = error instanceof AccessError ? error.code : 'connection-failed';
      if (!error.remoteDenied) {
        // Wait for receipt before Trystero tears the pending transport down.
        // Otherwise a refusal reason can be lost behind its close notification.
        let timer;
        try {
          await send({type: 'denied', code});
          const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new AccessError('denial-timeout')), 1000); });
          for (let i = 0; i < 5; i++) {
            const {data} = await Promise.race([receive(), deadline]);
            if (data?.type === 'denied-ack') break;
            if (data?.type === 'denied') { await send({type: 'denied-ack'}); break; }
          }
        } catch { /* An uncooperative or closed transport still fails closed. */ }
        finally { clearTimeout(timer); }
      }
      this.onError(code, {candidate: selfRejected || !!(error.remoteDenied && remoteMember)});
      throw new AccessError(code);
    }
  }
  async replace(key) {
    if (this.active || this.pending) fail('participant-active');
    const state = await inspectJournal(this.room, this.journal);
    const ownSlot = state.members.indexOf(this.identity.publicKey);
    if (ownSlot < 0 || !state.members[1 - ownSlot]) fail('replacement-denied');
    if (this.active || this.pending) fail('participant-active');
    // Block new handshakes for the entire durable update, including awaits.
    this.pending = Symbol('replacement');
    try { await this.persist(await changeSeat(this.room, this.journal, this.identity, 1 - ownSlot, key)); }
    finally { this.pending = null; }
  }
}
const BACKUP_ITERATIONS = 600000;
const BACKUP_AAD = enc.encode('cinesync-identity-backup-v1');
async function backupKey(password, salt, usages) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) fail('backup-password');
  const material = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name: 'PBKDF2', hash: 'SHA-256', salt, iterations: BACKUP_ITERATIONS}, material, {name: 'AES-GCM', length: 256}, false, usages);
}
export async function encryptBackup(identity, rooms, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await backupKey(password, salt, ['encrypt']);
  const privateKey = base64(await crypto.subtle.exportKey('pkcs8', identity.privateKey));
  const plain = enc.encode(JSON.stringify({v: 1, publicKey: identity.publicKey, privateKey, rooms}));
  if (plain.length > 2 * 1024 * 1024 || rooms.length > 100) fail('backup-limit');
  const ciphertext = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: BACKUP_AAD}, key, plain);
  return JSON.stringify({format: 'cinesync-backup-v1', iterations: BACKUP_ITERATIONS, salt: base64(salt), iv: base64(iv), ciphertext: base64(ciphertext)});
}
export async function decryptBackup(text, password) {
  try {
    if (typeof text !== 'string' || text.length > 4 * 1024 * 1024) fail('invalid-backup');
    const file = JSON.parse(text);
    if (file.format !== 'cinesync-backup-v1' || file.iterations !== BACKUP_ITERATIONS) fail('invalid-backup');
    const salt = unbase64(file.salt), iv = unbase64(file.iv);
    if (salt.length !== 16 || iv.length !== 12) fail('invalid-backup');
    const key = await backupKey(password, salt, ['decrypt']);
    const plain = await crypto.subtle.decrypt({name: 'AES-GCM', iv, additionalData: BACKUP_AAD}, key, unbase64(file.ciphertext));
    const data = JSON.parse(dec.decode(plain));
    if (data.v !== 1 || !Array.isArray(data.rooms) || data.rooms.length > 100) fail('invalid-backup');
    const privateKey = await crypto.subtle.importKey('pkcs8', unbase64(data.privateKey), {name: 'ECDSA', namedCurve: 'P-256'}, true, ['sign']);
    const identity = {privateKey, publicKey: data.publicKey};
    const challenge = ['cinesync-backup-check', randomHex()];
    if (!await verify(identity.publicKey, await sign(identity, challenge), challenge)) fail('invalid-backup');
    for (const record of data.rooms) {
      const room = await describeRoom(record.token);
      if (room.id !== record.id) fail('invalid-backup');
      await inspectJournal(room, record.journal);
    }
    return {identity, rooms: data.rooms};
  } catch (error) {
    if (error instanceof AccessError && error.code === 'backup-password') throw error;
    fail('invalid-backup');
  }
}
