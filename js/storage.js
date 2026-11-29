import { createSeedTrips, normalizeTrip } from './seed.js?v=3';

const DB_NAME = 'travel_journal_pwa_db';
const DB_VERSION = 1;
const STORE_TRIPS = 'trips';
const STORE_BLOBS = 'mediaBlobs';
const SETTINGS_KEY = 'travel_journal_pwa_settings_v1';
const FALLBACK_TRIPS_KEY = 'travel_journal_pwa_trips_fallback_v1';

let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_TRIPS)) {
        db.createObjectStore(STORE_TRIPS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      console.warn('IndexedDB unavailable, falling back to localStorage:', req.error);
      resolve(null);
    };
  });
  return dbPromise;
}

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const deprecatedModels = new Set(['gemini-2.0-flash', 'gemini-2.5-flash', 'gemini-2.5-pro']);
    const savedModel = parsed.geminiModel && !deprecatedModels.has(parsed.geminiModel)
      ? parsed.geminiModel
      : 'gemini-3.5-flash-lite';
    return {
      initialized: Boolean(parsed.initialized),
      selectedTripId: parsed.selectedTripId || null,
      activeTab: parsed.activeTab || 'all',
      customApiKey: parsed.customApiKey || '',
      geminiModel: savedModel,
      firebaseConfigJson: parsed.firebaseConfigJson || '',
      pwaBannerDismissed: Boolean(parsed.pwaBannerDismissed),
    };
  } catch (_) {
    return {
      initialized: false,
      selectedTripId: null,
      activeTab: 'all',
      customApiKey: '',
      geminiModel: 'gemini-3.5-flash-lite',
      firebaseConfigJson: '',
      pwaBannerDismissed: false,
    };
  }
}

export function saveSettings(partial) {
  try {
    const current = loadSettings();
    const next = { ...current, ...partial };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    return next;
  } catch (err) {
    console.warn('Settings save failed:', err);
    return partial;
  }
}

async function idbGetAll(storeName) {
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName, value) {
  const db = await openDB();
  if (!db) return false;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(storeName, key) {
  const db = await openDB();
  if (!db) return false;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet(storeName, key) {
  const db = await openDB();
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

function saveTripsFallback(trips) {
  try {
    localStorage.setItem(FALLBACK_TRIPS_KEY, JSON.stringify(trips));
  } catch (err) {
    console.warn('localStorage fallback quota exceeded:', err);
  }
}

function loadTripsFallback() {
  try {
    const raw = localStorage.getItem(FALLBACK_TRIPS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (_) {
    return [];
  }
}

export async function loadLocalTrips() {
  const settings = loadSettings();
  let trips = [];
  const idbRows = await idbGetAll(STORE_TRIPS);

  if (idbRows !== null) {
    trips = idbRows.map(normalizeTrip);
  } else {
    trips = loadTripsFallback().map(normalizeTrip);
  }

  if (trips.length === 0 && !settings.initialized) {
    const seeds = createSeedTrips().map(normalizeTrip);
    for (const s of seeds) {
      await saveLocalTrip(s);
    }
    saveSettings({ initialized: true });
    trips = seeds;
  } else if (!settings.initialized) {
    saveSettings({ initialized: true });
  }

  trips.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  return trips;
}

export async function saveLocalTrip(tripData) {
  const normalized = normalizeTrip(tripData);
  const ok = await idbPut(STORE_TRIPS, normalized);
  if (!ok) {
    const current = loadTripsFallback();
    const idx = current.findIndex((t) => t.id === normalized.id);
    if (idx >= 0) current[idx] = normalized;
    else current.push(normalized);
    saveTripsFallback(current);
  }
  return normalized;
}

export async function deleteLocalTrip(tripId) {
  const ok = await idbDelete(STORE_TRIPS, tripId);
  if (!ok) {
    const current = loadTripsFallback().filter((t) => t.id !== tripId);
    saveTripsFallback(current);
  }
}

export async function saveMediaBlob(mediaId, blob) {
  try {
    return await idbPut(STORE_BLOBS, { id: mediaId, blob, savedAt: Date.now() });
  } catch (err) {
    console.warn('Video blob save failed:', err);
    return false;
  }
}

export async function loadMediaBlob(mediaId) {
  try {
    const row = await idbGet(STORE_BLOBS, mediaId);
    return row?.blob || null;
  } catch (_) {
    return null;
  }
}

export async function deleteMediaBlob(mediaId) {
  try {
    await idbDelete(STORE_BLOBS, mediaId);
  } catch (_) {
    // ignore
  }
}

export async function restoreSeedTripsLocal() {
  const seeds = createSeedTrips().map(normalizeTrip);
  for (const s of seeds) {
    await saveLocalTrip(s);
  }
  saveSettings({ initialized: true });
  return loadLocalTrips();
}

export async function getStorageInfo() {
  const result = { persistent: false, usageMB: null, quotaMB: null, engine: 'IndexedDB' };
  const db = await openDB();
  if (!db) result.engine = 'localStorage';
  if (navigator.storage?.persisted) {
    try {
      result.persistent = await navigator.storage.persisted();
    } catch (_) {}
  }
  if (navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      if (typeof est.usage === 'number') result.usageMB = (est.usage / (1024 * 1024)).toFixed(2);
      if (typeof est.quota === 'number') result.quotaMB = (est.quota / (1024 * 1024)).toFixed(0);
    } catch (_) {}
  }
  return result;
}

export async function requestPersistentStorage() {
  if (navigator.storage?.persist) {
    try {
      return await navigator.storage.persist();
    } catch (_) {
      return false;
    }
  }
  return false;
}

// =========================================================================
// OPTIONAL DYNAMIC FIREBASE CLOUD SYNC (Never blocks offline startup!)
// =========================================================================
export async function initOptionalFirebaseSync({ onTripsSnapshot, onStatusChange }) {
  const settings = loadSettings();
  let rawConfig = null;
  if (typeof window.__firebase_config !== 'undefined' && window.__firebase_config) {
    rawConfig = window.__firebase_config;
  } else if (settings.firebaseConfigJson) {
    rawConfig = settings.firebaseConfigJson;
  }

  if (!rawConfig || !navigator.onLine) {
    return null;
  }

  try {
    const firebaseConfig = typeof rawConfig === 'string' ? JSON.parse(rawConfig) : rawConfig;
    if (!firebaseConfig || !firebaseConfig.apiKey || !firebaseConfig.projectId) {
      return null;
    }

    const [
      { initializeApp, getApps },
      { getAuth, signInAnonymously, signInWithCustomToken },
      { getFirestore, collection, doc, setDoc, deleteDoc, onSnapshot },
    ] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js'),
    ]);

    const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
    const auth = getAuth(app);
    const db = getFirestore(app);
    const appId = typeof window.__app_id !== 'undefined' ? window.__app_id : 'travel-journal-archive';

    if (typeof window.__initial_auth_token !== 'undefined' && window.__initial_auth_token) {
      await signInWithCustomToken(auth, window.__initial_auth_token);
    } else if (!auth.currentUser) {
      await signInAnonymously(auth);
    }

    const user = auth.currentUser;
    if (!user) return null;

    const tripsCol = collection(db, 'artifacts', appId, 'users', user.uid, 'trips');
    onStatusChange?.('cloud', '실시간 클라우드 + 기기 동기화 중');

    const unsubscribe = onSnapshot(
      tripsCol,
      async (snapshot) => {
        const loaded = [];
        snapshot.forEach((docSnap) => {
          loaded.push(normalizeTrip({ id: docSnap.id, ...docSnap.data() }));
        });
        loaded.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        if (loaded.length > 0) {
          for (const t of loaded) {
            await saveLocalTrip(t);
          }
          onTripsSnapshot?.(loaded);
        }
      },
      (err) => {
        console.warn('Firestore snapshot warning:', err);
        onStatusChange?.('local', '기기 영구 저장 중 (클라우드 일시 중단)');
      }
    );

    return {
      async saveTrip(tripData) {
        const ref = doc(db, 'artifacts', appId, 'users', user.uid, 'trips', tripData.id);
        await setDoc(ref, tripData);
      },
      async deleteTrip(tripId) {
        await deleteDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'trips', tripId));
      },
      unsubscribe,
    };
  } catch (err) {
    console.warn('Optional Firebase sync skipped:', err);
    return null;
  }
}
