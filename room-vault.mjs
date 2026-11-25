import {newIdentity, mergeJournals, AccessError} from './room-security.mjs';

// CryptoKeys and room history remain local. Export happens only into an encrypted file.
let opened;
function db() {
  if (!opened) opened = new Promise((resolve, reject) => {
    const request = indexedDB.open('cinesync-security-v2', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('identity');
      request.result.createObjectStore('rooms', {keyPath: 'id'});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new AccessError('storage-unavailable'));
  });
  return opened;
}
async function transaction(stores, mode, action) {
  const database = await db();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(stores, mode);
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onerror = tx.onabort = () => reject(new AccessError('storage-unavailable'));
    action(tx, value => { result = value; });
  });
}
function locks() {
  if (!navigator.locks) throw new AccessError('locks-unavailable');
  return navigator.locks;
}
export async function getIdentity() {
  return locks().request('cinesync-v2-vault', async () => {
    let identity = await transaction(['identity'], 'readonly', (tx, done) => {
      const request = tx.objectStore('identity').get('self');
      request.onsuccess = () => done(request.result);
    });
    if (!identity) {
      identity = await newIdentity();
      await transaction(['identity'], 'readwrite', tx => tx.objectStore('identity').put(identity, 'self'));
    }
    return identity;
  });
}
export function getRoom(id) {
  return transaction(['rooms'], 'readonly', (tx, done) => {
    const request = tx.objectStore('rooms').get(id);
    request.onsuccess = () => done(request.result);
  });
}
export function saveRoom(room, journal) {
  return transaction(['rooms'], 'readwrite', tx => tx.objectStore('rooms').put({id: room.id, token: room.token, journal}));
}
export function getRooms() {
  return transaction(['rooms'], 'readonly', (tx, done) => {
    const request = tx.objectStore('rooms').getAll();
    request.onsuccess = () => done(request.result);
  });
}
export async function restoreVault(backup) {
  return locks().request('cinesync-v2-identity-use', {ifAvailable: true}, async lock => {
    if (!lock) throw new AccessError('room-open');
    return locks().request('cinesync-v2-vault', async () => {
    // Never roll a known room back to an older backup or overwrite a divergent history.
    const rooms = [];
    for (const record of backup.rooms) {
      const existing = await getRoom(record.id);
      rooms.push({...record, journal: existing ? mergeJournals(existing.journal, record.journal) : record.journal});
    }
    await transaction(['identity', 'rooms'], 'readwrite', tx => {
      tx.objectStore('identity').put(backup.identity, 'self');
      for (const record of rooms) tx.objectStore('rooms').put(record);
    });
    });
  });
}
export async function lockRoom(id) {
  let releaseIdentity;
  let identityReady, identityFailed;
  const usingIdentity = new Promise((resolve, reject) => { identityReady = resolve; identityFailed = reject; });
  locks().request('cinesync-v2-identity-use', {mode: 'shared'}, () => new Promise(resolve => {
    releaseIdentity = resolve; identityReady();
  })).catch(identityFailed);
  await usingIdentity;
  let unlock;
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  locks().request('cinesync-v2-room-' + id, {ifAvailable: true}, lock => {
    if (!lock) { releaseIdentity(); rejectReady(new AccessError('room-open')); return; }
    return new Promise(resolve => {
      unlock = resolve;
      resolveReady(() => { unlock(); releaseIdentity(); });
    });
  }).catch(error => { releaseIdentity(); rejectReady(error); });
  return ready;
}
