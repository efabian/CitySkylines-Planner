export interface SavedMapSlotMeta {
  id: string;
  name: string;
  seed: string;
  biome: string;
  savedAt: string;
  sizeBytes: number;
}

interface StoredMapRecord extends SavedMapSlotMeta {
  data: Uint8Array;
}

const DB_NAME = 'city-planner-storage';
const DB_VERSION = 1;
const STORE_NAME = 'csmaps';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this environment.'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Failed to open IndexedDB'));
  });
}

export async function saveMapToSlot(
  id: string,
  meta: Omit<SavedMapSlotMeta, 'id' | 'sizeBytes'>,
  data: Uint8Array,
): Promise<SavedMapSlotMeta> {
  const db = await openDatabase();
  const record: StoredMapRecord = {
    id,
    ...meta,
    sizeBytes: data.byteLength,
    data,
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => {
      db.close();
      resolve({
        id: record.id,
        name: record.name,
        seed: record.seed,
        biome: record.biome,
        savedAt: record.savedAt,
        sizeBytes: record.sizeBytes,
      });
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Failed to write map slot to IndexedDB'));
    };
  });
}

export async function loadMapFromSlot(id: string): Promise<Uint8Array | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(id);
    req.onsuccess = () => {
      db.close();
      const rec = req.result as StoredMapRecord | undefined;
      resolve(rec ? new Uint8Array(rec.data) : null);
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('Failed to load map slot from IndexedDB'));
    };
  });
}

export async function listMapSlots(): Promise<SavedMapSlotMeta[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => {
      db.close();
      const records = (req.result as StoredMapRecord[]) ?? [];
      resolve(
        records
          .map(({ id, name, seed, biome, savedAt, sizeBytes }) => ({
            id,
            name,
            seed,
            biome,
            savedAt,
            sizeBytes,
          }))
          .sort((a, b) => b.savedAt.localeCompare(a.savedAt)),
      );
    };
    req.onerror = () => {
      db.close();
      reject(req.error ?? new Error('Failed to list map slots'));
    };
  });
}
