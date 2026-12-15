/** DZ enregistrées sur l'appareil (IndexedDB) : tout ce qu'il faut pour les réafficher sans réseau. */
const DB = 'prepposer', STORE = 'dz';
function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode), st = t.objectStore(STORE); let out;
    Promise.resolve(fn(st)).then((v) => { out = v; });
    t.oncomplete = () => { db.close(); res(out); }; t.onerror = () => { db.close(); rej(t.error); };
  });
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const saveDZ = (rec) => tx('readwrite', (st) => req(st.put(rec)));
export const deleteDZ = (id) => tx('readwrite', (st) => req(st.delete(id)));
export const getDZ = (id) => tx('readonly', (st) => req(st.get(id)));
/** Liste légère (sans les grilles), la plus récente d'abord. */
export async function listDZ() {
  const all = await tx('readonly', (st) => req(st.getAll()));
  return all.map(({ id, name, lat, lon, savedAt, verdict, profile }) => ({ id, name, lat, lon, savedAt, verdict, profile }))
    .sort((a, b) => b.savedAt - a.savedAt);
}
