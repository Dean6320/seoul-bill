export const DB_NAME = 'kr_trip_bill_db';
export const DB_VERSION = 1;

const STORES = {
  TRIPS: 'trips',
  DAYS: 'dayRecords',
  EXPENSES: 'expenses',
  RECEIPTS: 'receipts',
};

let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORES.TRIPS)) {
        db.createObjectStore(STORES.TRIPS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORES.DAYS)) {
        const s = db.createObjectStore(STORES.DAYS, { keyPath: 'id' });
        s.createIndex('tripId', 'tripId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.EXPENSES)) {
        const s = db.createObjectStore(STORES.EXPENSES, { keyPath: 'id' });
        s.createIndex('tripId', 'tripId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.RECEIPTS)) {
        const s = db.createObjectStore(STORES.RECEIPTS, { keyPath: 'id' });
        s.createIndex('tripId', 'tripId', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('无法打开本地数据库 IndexedDB'));
    };
  });
  return dbPromise;
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('数据库事务已中止'));
  });
}

export async function listTrips() {
  const db = await openDb();
  const tx = db.transaction(STORES.TRIPS, 'readonly');
  const rows = await reqToPromise(tx.objectStore(STORES.TRIPS).getAll());
  return rows.sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')));
}

export async function getTripBundle(tripId) {
  const db = await openDb();
  const tx = db.transaction([STORES.TRIPS, STORES.DAYS, STORES.EXPENSES, STORES.RECEIPTS], 'readonly');
  const [trip, dayRecords, expenses, receipts] = await Promise.all([
    reqToPromise(tx.objectStore(STORES.TRIPS).get(tripId)),
    reqToPromise(tx.objectStore(STORES.DAYS).index('tripId').getAll(tripId)),
    reqToPromise(tx.objectStore(STORES.EXPENSES).index('tripId').getAll(tripId)),
    reqToPromise(tx.objectStore(STORES.RECEIPTS).index('tripId').getAll(tripId)),
  ]);
  return { trip: trip || null, dayRecords, expenses, receipts };
}

export async function saveTrip(trip) {
  const db = await openDb();
  const next = { ...trip, updatedAt: new Date().toISOString() };
  const tx = db.transaction(STORES.TRIPS, 'readwrite');
  tx.objectStore(STORES.TRIPS).put(next);
  await txDone(tx);
  return next;
}

export async function deleteTripCascade(tripId) {
  const db = await openDb();
  const tx = db.transaction([STORES.TRIPS, STORES.DAYS, STORES.EXPENSES, STORES.RECEIPTS], 'readwrite');
  tx.objectStore(STORES.TRIPS).delete(tripId);
  for (const storeName of [STORES.DAYS, STORES.EXPENSES, STORES.RECEIPTS]) {
    const store = tx.objectStore(storeName);
    const keys = await reqToPromise(store.index('tripId').getAllKeys(tripId));
    for (const k of keys) store.delete(k);
  }
  await txDone(tx);
}

async function putInStore(storeName, record) {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).put(record);
  await txDone(tx);
  return record;
}

async function deleteFromStore(storeName, id) {
  const db = await openDb();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(id);
  await txDone(tx);
}

export const saveDayRecord = (record) => putInStore(STORES.DAYS, record);
export const deleteDayRecord = (id) => deleteFromStore(STORES.DAYS, id);
export const saveExpense = (expense) => putInStore(STORES.EXPENSES, expense);
export const deleteExpense = (id) => deleteFromStore(STORES.EXPENSES, id);
export const saveReceipt = (receipt) => putInStore(STORES.RECEIPTS, receipt);
export const deleteReceipt = (id) => deleteFromStore(STORES.RECEIPTS, id);

export async function importTripBundle({ trip, dayRecords = [], expenses = [], receipts = [] }) {
  const db = await openDb();
  const tx = db.transaction([STORES.TRIPS, STORES.DAYS, STORES.EXPENSES, STORES.RECEIPTS], 'readwrite');
  tx.objectStore(STORES.TRIPS).put({ ...trip, updatedAt: new Date().toISOString() });
  for (const d of dayRecords) tx.objectStore(STORES.DAYS).put(d);
  for (const e of expenses) tx.objectStore(STORES.EXPENSES).put(e);
  for (const r of receipts) tx.objectStore(STORES.RECEIPTS).put(r);
  await txDone(tx);
  return trip.id;
}
