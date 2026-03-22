const CATEGORIES = /** @type {const} */ (["tops", "pants", "dresses", "others"]);

const CATEGORY_TO_LAYER_SELECTOR = /** @type {const} */ ({
  tops: ".tops-layer",
  pants: ".pants-layer",
  dresses: ".dresses-layer",
  others: ".others-layer",
});

const CATEGORY_TO_ASSET_DIR = /** @type {const} */ ({
  tops: "/assets/clothes/tops/",
  pants: "/assets/clothes/pants/",
  dresses: "/assets/clothes/dresses/",
  others: "/assets/clothes/others/",
});

const BACKGROUNDS_DIR = "/assets/backgrounds/";
const MODELS_DIR = "/assets/models/";
const DEFAULT_MODEL_SRC = "/assets/person.png";
const STORAGE_KEY_BG = "dressingapp.background";
const STORAGE_KEY_MODEL = "dressingapp.model";
const STORAGE_KEY_CUSTOM_BACKGROUNDS = "dressingapp.customBackgrounds";
const STORAGE_KEY_CUSTOM_MODELS = "dressingapp.customModels";
const STORAGE_KEY_LOOKS = "dressingapp.looks";

const FALLBACK_MANIFEST = /** @type {Record<string, string[]>} */ ({
  tops: [
    "top_08.png",
    "top_09.png",
    "top_10.png",
    "top_11.png",
    "top_12.png",
    "top_13.png",
    "top_14.png",
    "top_15.png",
    "top_16.png",
    "top_17.png",
    "top_19.png",
    "top_20.png",
    "top_21.png",
    "tops_01.png",
    "tops_02.png",
    "tops_03.png",
    "tops_04.png",
    "tops_05.png",
    "tops_06.png",
    "tops_07.png",
  ],
  pants: [
    "pants_01.png",
    "pants_02.png",
    "pants_03.png",
    "pants_04.png",
    "pants_05.png",
    "pants_06.png",
    "pants_07.png",
    "pants_08.png",
    "pants_09.png",
    "pants_10.png",
    "pants_11.png",
    "pants_12.png",
    "pants_13.png",
    "pants_14.png",
  ],
  dresses: ["dress_01.png", "dress_02.png", "dress_03.png", "dress_04.png", "dress_05.png", "dress_06.png", "dress_07.png", "dress_08.png"],
  others: ["others_01.png"],
});

const FALLBACK_BACKGROUNDS = ["Background_01.png", "Background_02.png", "Background_03.png"];
const FALLBACK_MODELS = ["model_01.png", "model_02.png", "model_03.png"];

const DOUBLE_TAP_MS = 320;
let pendingDeleteCard = null;
let pendingDeleteMeta = null;
let deleteDialogBound = false;
const lastTapAtByCard = new WeakMap();
/** 旧版库名，启动时若新库无数据则迁移上传记录 */
const LEGACY_IDB_NAME = "DressingAppDB";
const IDB_DB_NAME = "DressingRoomDB";
const IDB_DB_VERSION = 4;
const IDB_CLOTHES_STORE = "uploadedClothes";
/** Lookbook 穿搭快照（预览图 + 模特/图层路径） */
const IDB_SAVED_LOOKS_STORE = "saved_looks";
/** 内置服装文件索引（与 assets/clothes 下实际 .png 同步；删除文件后会从此库移除） */
const IDB_CLOTHES_BUILTIN_STORE = "clothesBuiltinIndex";
/** 用户从 Wardrobe/Dressing 移除的内置服装（双向同步隐藏） */
const IDB_REMOVED_BUILTIN_STORE = "removedBuiltinClothes";
let clothesDbPromise = null;
let legacyMigrationAttempted = false;
/** localStorage → IDB saved_looks 一次性迁移是否已执行 */
let looksMigratedFromLocalStorage = false;
/** @type {Set<string>} */
const removedBuiltinKeys = new Set();
/** 当前选中的衣服分类（Dressing Room 悬浮导航 + 相册导入目标分类） */
let currentActiveCategory = "tops";
/** Wardrobe 横向胶囊筛选：all | tops | pants | dresses | others */
let wardrobeListFilter = "all";
/** @type {Record<string, string[]> | null} */
let masterInventoryCache = null;
let uploadedClothesByCategory = {
  tops: [],
  pants: [],
  dresses: [],
  others: [],
};

function removedBuiltinRecordId(category, fileName) {
  return `${category}::${fileName}`;
}

function qs(sel, root = document) {
  const el = root.querySelector(sel);
  if (!el) throw new Error(`Missing element: ${sel}`);
  return el;
}

function qso(sel, root = document) {
  return root.querySelector(sel);
}

function makeEmptyUploadedMap() {
  return { tops: [], pants: [], dresses: [], others: [] };
}

function idbGetAllFromDb(db, storeName) {
  return new Promise((resolve) => {
    if (!db.objectStoreNames.contains(storeName)) {
      resolve([]);
      return;
    }
    const tx = db.transaction(storeName, "readonly");
    const r = tx.objectStore(storeName).getAll();
    r.onsuccess = () => resolve(Array.isArray(r.result) ? r.result : []);
    r.onerror = () => resolve([]);
  });
}

function openLegacyIndexedDb(name, version) {
  return new Promise((resolve) => {
    const req = indexedDB.open(name, version);
    req.onerror = () => resolve(null);
    req.onsuccess = () => resolve(req.result);
  });
}

async function migrateLegacyUploadedClothesIfTargetEmpty(targetDb) {
  if (legacyMigrationAttempted) return;
  legacyMigrationAttempted = true;
  const existing = await idbGetAllFromDb(targetDb, IDB_CLOTHES_STORE);
  if (existing.length > 0) return;
  const legDb = await openLegacyIndexedDb(LEGACY_IDB_NAME, 2);
  if (!legDb || !legDb.objectStoreNames.contains(IDB_CLOTHES_STORE)) {
    legDb?.close();
    return;
  }
  const legacyRows = await idbGetAllFromDb(legDb, IDB_CLOTHES_STORE);
  legDb.close();
  if (!legacyRows.length) return;
  await new Promise((resolve, reject) => {
    const tx = targetDb.transaction(IDB_CLOTHES_STORE, "readwrite");
    const s = tx.objectStore(IDB_CLOTHES_STORE);
    legacyRows.forEach((row) => s.put(row));
    tx.oncomplete = () => resolve(undefined);
    tx.onerror = () => reject(tx.error);
  });
}

async function refreshRemovedBuiltinKeysFromDb(db) {
  removedBuiltinKeys.clear();
  if (!db.objectStoreNames.contains(IDB_REMOVED_BUILTIN_STORE)) return;
  const rows = await idbGetAllFromDb(db, IDB_REMOVED_BUILTIN_STORE);
  rows.forEach((row) => {
    if (row?.id) removedBuiltinKeys.add(row.id);
  });
}

async function idbPutRemovedBuiltinRecord(record) {
  const db = await openClothesDb();
  if (!db || !db.objectStoreNames.contains(IDB_REMOVED_BUILTIN_STORE)) return false;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_REMOVED_BUILTIN_STORE, "readwrite");
    tx.objectStore(IDB_REMOVED_BUILTIN_STORE).put(record);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

function openClothesDb() {
  if (!("indexedDB" in window)) return Promise.resolve(null);
  if (clothesDbPromise) return clothesDbPromise;

  clothesDbPromise = new Promise((resolve) => {
    const req = indexedDB.open(IDB_DB_NAME, IDB_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_CLOTHES_STORE)) {
        const store = db.createObjectStore(IDB_CLOTHES_STORE, { keyPath: "id" });
        store.createIndex("category", "category", { unique: false });
      }
      if (!db.objectStoreNames.contains(IDB_CLOTHES_BUILTIN_STORE)) {
        const builtin = db.createObjectStore(IDB_CLOTHES_BUILTIN_STORE, { keyPath: "id" });
        builtin.createIndex("category", "category", { unique: false });
      }
      if (!db.objectStoreNames.contains(IDB_REMOVED_BUILTIN_STORE)) {
        const rm = db.createObjectStore(IDB_REMOVED_BUILTIN_STORE, { keyPath: "id" });
        rm.createIndex("category", "category", { unique: false });
      }
      if (!db.objectStoreNames.contains(IDB_SAVED_LOOKS_STORE)) {
        db.createObjectStore(IDB_SAVED_LOOKS_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = async () => {
      const db = req.result;
      try {
        await migrateLegacyUploadedClothesIfTargetEmpty(db);
        await refreshRemovedBuiltinKeysFromDb(db);
      } catch {
        /* ignore */
      }
      resolve(db);
    };
    req.onerror = () => resolve(null);
  });

  return clothesDbPromise;
}

async function idbGetAllUploadedClothes() {
  const db = await openClothesDb();
  if (!db) return [];
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_CLOTHES_STORE, "readonly");
    const store = tx.objectStore(IDB_CLOTHES_STORE);
    const req = store.getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => resolve([]);
  });
}

async function idbSaveUploadedCloth(record) {
  const db = await openClothesDb();
  if (!db) return false;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_CLOTHES_STORE, "readwrite");
    tx.objectStore(IDB_CLOTHES_STORE).put(record);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

async function idbDeleteUploadedCloth(id) {
  const db = await openClothesDb();
  if (!db) return false;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_CLOTHES_STORE, "readwrite");
    tx.objectStore(IDB_CLOTHES_STORE).delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

async function idbPutSavedLook(look) {
  const db = await openClothesDb();
  if (!db || !db.objectStoreNames.contains(IDB_SAVED_LOOKS_STORE)) return false;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_SAVED_LOOKS_STORE, "readwrite");
    tx.objectStore(IDB_SAVED_LOOKS_STORE).put(look);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

async function idbGetAllSavedLooks() {
  const db = await openClothesDb();
  if (!db || !db.objectStoreNames.contains(IDB_SAVED_LOOKS_STORE)) return [];
  return idbGetAllFromDb(db, IDB_SAVED_LOOKS_STORE);
}

async function idbDeleteSavedLook(id) {
  const db = await openClothesDb();
  if (!db || !db.objectStoreNames.contains(IDB_SAVED_LOOKS_STORE)) return false;
  return new Promise((resolve) => {
    const tx = db.transaction(IDB_SAVED_LOOKS_STORE, "readwrite");
    tx.objectStore(IDB_SAVED_LOOKS_STORE).delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

/** 将旧版 localStorage 中的 looks 迁入 saved_looks（仅当表为空时） */
async function migrateLooksFromLocalStorageToIdb() {
  if (looksMigratedFromLocalStorage) return;
  const db = await openClothesDb();
  // 打开失败时下次再试，避免永久跳过迁移
  if (!db) {
    return;
  }
  if (!db.objectStoreNames.contains(IDB_SAVED_LOOKS_STORE)) {
    return;
  }
  const existing = await idbGetAllFromDb(db, IDB_SAVED_LOOKS_STORE);
  if (existing.length > 0) {
    looksMigratedFromLocalStorage = true;
    return;
  }
  const leg = getStoredList(STORAGE_KEY_LOOKS);
  if (!leg.length) {
    looksMigratedFromLocalStorage = true;
    return;
  }
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_SAVED_LOOKS_STORE, "readwrite");
      const s = tx.objectStore(IDB_SAVED_LOOKS_STORE);
      leg.forEach((look) => {
        if (look?.id) s.put(look);
      });
      tx.oncomplete = () => resolve(undefined);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return;
  }
  try {
    localStorage.removeItem(STORAGE_KEY_LOOKS);
  } catch {
    /* ignore */
  }
  looksMigratedFromLocalStorage = true;
}

async function getSavedLooks() {
  await migrateLooksFromLocalStorageToIdb();
  const all = await idbGetAllSavedLooks();
  return Array.isArray(all) ? all : [];
}

/** 保留最新 max 条，删除多余记录 */
async function idbTrimSavedLooks(max = 120) {
  const all = await getSavedLooks();
  if (all.length <= max) return;
  const sorted = [...all].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const keep = new Set(sorted.slice(0, max).map((l) => l.id));
  for (const l of all) {
    if (!keep.has(l.id)) await idbDeleteSavedLook(l.id);
  }
}

async function loadUploadedClothesFromDB() {
  const rows = await idbGetAllUploadedClothes();
  const next = makeEmptyUploadedMap();
  rows.forEach((row) => {
    const cat = row?.category;
    if (!CATEGORIES.includes(cat)) return;
    if (!row?.dataUrl) return;
    next[cat].push(row);
  });
  CATEGORIES.forEach((cat) => {
    next[cat].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  });
  uploadedClothesByCategory = next;
}

function normalizeAssetUrlsForFileProtocol() {
  // 统一使用 /assets/icons/（按项目规范）
  const r = document.documentElement.style;
  r.setProperty("--icon-shape", 'url("/assets/icons/Icon-Shape.svg")');
  r.setProperty("--icon-dresses", 'url("/assets/icons/Icon-Dresses.svg")');
  r.setProperty("--icon-pants", 'url("/assets/icons/Icon-Pants.svg")');
  r.setProperty("--icon-tops", 'url("/assets/icons/Icon-Tops.svg")');
  r.setProperty("--icon-others", 'url("/assets/icons/Icon-Others.svg")');
  r.setProperty("--icon-dressing-room", 'url("/assets/icons/Icon-Dressing-Room.svg")');
  r.setProperty("--icon-lookbook", 'url("/assets/icons/Icon-Lookbook.svg")');
  r.setProperty("--icon-wardrobe", 'url("/assets/icons/Icon-Wardrobe.svg")');
  r.setProperty("--icon-settings", 'url("/assets/icons/Icon-Button-Settings.svg")');
  r.setProperty("--icon-dislike", 'url("/assets/icons/Icon-Button-Dislike.svg")');
}

function clearImg(imgEl) {
  imgEl.removeAttribute("src");
  imgEl.removeAttribute("srcset");
}

function applyAppBackground(src) {
  const val = src ? `url("${src}")` : "none";
  document.documentElement.style.setProperty("--app-background-image", val);
}

function applyBaseModel(src) {
  const v = src || DEFAULT_MODEL_SRC;
  qs(".base-model").src = v;
}

function createClothingItemId(category, fileName, src, isObjectUrl) {
  if (isObjectUrl) {
    const seed = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return `${category}-upload-${seed}`;
  }
  return `${category}-${fileName || src}`;
}

function clearLayerIfMatches(category, src) {
  const selector = CATEGORY_TO_LAYER_SELECTOR[category];
  if (!selector) return;
  const layer = document.querySelector(selector);
  if (!layer) return;
  if (layer.getAttribute("src") === src) {
    clearImg(layer);
  }
}

function handleReset() {
  [qs(".pants-layer"), qs(".dresses-layer"), qs(".tops-layer"), qs(".others-layer")].forEach(clearImg);
  document.querySelectorAll(".card.is-active").forEach((c) => c.classList.remove("is-active"));
}

function applyMutualExclusion(selectedCategory) {
  const tops = qs(".tops-layer");
  const pants = qs(".pants-layer");
  const dresses = qs(".dresses-layer");

  if (selectedCategory === "dresses") {
    clearImg(tops);
    clearImg(pants);
  } else if (selectedCategory === "tops" || selectedCategory === "pants") {
    clearImg(dresses);
  }
}

function setLayerImage(category, src) {
  const selector = CATEGORY_TO_LAYER_SELECTOR[category];
  const layer = qs(selector);
  applyMutualExclusion(category);
  layer.src = src;
}

function getCurrentLookSnapshot(previewDataUrl = "") {
  return {
    id: `look-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    preview: previewDataUrl,
    modelSrc: qs(".base-model").getAttribute("src") || DEFAULT_MODEL_SRC,
    layers: {
      pants: qs(".pants-layer").getAttribute("src") || "",
      dresses: qs(".dresses-layer").getAttribute("src") || "",
      tops: qs(".tops-layer").getAttribute("src") || "",
      others: qs(".others-layer").getAttribute("src") || "",
    },
  };
}

async function fetchManifest(category) {
  const base = CATEGORY_TO_ASSET_DIR[category];
  const url = `${base}manifest.json`;

  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return [];
    const data = await res.json();
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.items)) return data.items;
    return [];
  } catch {
    return [];
  }
}

async function fetchAssetList(baseDir, fallback) {
  try {
    const res = await fetch(`${baseDir}manifest.json`, { cache: "no-store" });
    if (!res.ok) return fallback;
    const data = await res.json();
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.items)) return data.items;
    return fallback;
  } catch {
    return fallback;
  }
}

/** 总表：/assets/clothes/inventory.json（可由 scripts/sync-clothes.mjs 生成） */
async function fetchMasterInventory() {
  if (masterInventoryCache) return masterInventoryCache;
  try {
    const res = await fetch("/assets/clothes/inventory.json", { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && typeof data === "object") {
      masterInventoryCache = data;
      return masterInventoryCache;
    }
    return null;
  } catch {
    return null;
  }
}

function invalidateMasterInventoryCache() {
  masterInventoryCache = null;
}

/** 检测静态资源是否仍可访问（文件被删则 false） */
async function checkAssetExists(url) {
  try {
    const res = await fetch(url, { method: "HEAD", cache: "no-store" });
    if (res.ok) return true;
    if (res.status === 405 || res.status === 501) {
      const r2 = await fetch(url, { method: "GET", cache: "no-store" });
      return r2.ok;
    }
    return false;
  } catch {
    return false;
  }
}

async function getCandidateFileNames(category) {
  const inv = await fetchMasterInventory();
  if (inv && Array.isArray(inv[category]) && inv[category].length) {
    return inv[category].map(String);
  }
  const manifest = await fetchManifest(category);
  if (manifest.length) return manifest.map(String);
  return (FALLBACK_MANIFEST[category] ?? []).map(String);
}

/**
 * 仅保留磁盘上仍存在的 .png；并同步 IndexedDB 内置索引表
 */
async function getValidatedCategoryList(category) {
  const names = await getCandidateFileNames(category);
  const baseDir = CATEGORY_TO_ASSET_DIR[category];
  const checked = await Promise.all(
    names.map(async (name) => {
      const url = `${baseDir}${encodeURIComponent(name)}`;
      const ok = await checkAssetExists(url);
      return ok ? name : null;
    })
  );
  const valid = checked.filter(Boolean);
  await syncBuiltinClothesDb(category, valid);
  clearLayerIfBuiltinFileRemoved(category, valid);
  return valid.filter((name) => !removedBuiltinKeys.has(removedBuiltinRecordId(category, name)));
}

async function syncBuiltinClothesDb(category, validFileNames) {
  const db = await openClothesDb();
  if (!db || !db.objectStoreNames.contains(IDB_CLOTHES_BUILTIN_STORE)) return;

  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_CLOTHES_BUILTIN_STORE, "readwrite");
    const store = tx.objectStore(IDB_CLOTHES_BUILTIN_STORE);
    const getAllReq = store.getAll();

    getAllReq.onsuccess = () => {
      const rows = Array.isArray(getAllReq.result) ? getAllReq.result : [];
      rows.forEach((row) => {
        if (row?.category === category && row?.id && !validFileNames.includes(row.fileName)) {
          store.delete(row.id);
        }
      });
      const ts = Date.now();
      validFileNames.forEach((fileName) => {
        store.put({
          id: `${category}::${fileName}`,
          category,
          fileName,
          updatedAt: ts,
        });
      });
    };

    tx.oncomplete = () => resolve(undefined);
    tx.onerror = () => reject(tx.error);
  });
}

function clearLayerIfBuiltinFileRemoved(category, validFileNames) {
  const selector = CATEGORY_TO_LAYER_SELECTOR[category];
  if (!selector) return;
  const layer = document.querySelector(selector);
  if (!layer) return;
  const src = layer.getAttribute("src");
  if (!src) return;
  const base = CATEGORY_TO_ASSET_DIR[category];
  if (!src.startsWith(base)) return;
  let fileName = "";
  try {
    fileName = decodeURIComponent(src.slice(base.length).split("?")[0] || "");
  } catch {
    fileName = src.slice(base.length).split("?")[0] || "";
  }
  if (!fileName || validFileNames.includes(fileName)) return;
  clearImg(layer);
  document.querySelectorAll(`.card[data-category="${category}"]`).forEach((c) => {
    if (c.dataset.src === src) c.classList.remove("is-active");
  });
}

/** 若 Look 引用的 /assets/clothes/ 图层文件已不存在，从 saved_looks 移除该条 */
async function pruneLooksWithMissingAssetLayers() {
  const looks = await getSavedLooks();
  if (!looks.length) return;
  const before = looks.length;

  for (const look of looks) {
    const layers = look?.layers || {};
    let drop = false;
    for (const cat of CATEGORIES) {
      const src = layers[cat];
      if (!src || typeof src !== "string") continue;
      if (src.startsWith("data:") || src.startsWith("blob:")) continue;
      if (src.includes("/assets/clothes/")) {
        const ok = await checkAssetExists(src);
        if (!ok) drop = true;
      }
    }
    if (drop) await idbDeleteSavedLook(look.id);
  }
  const after = await getSavedLooks();
  if (after.length !== before && document.querySelector(".app")?.getAttribute("data-page") === "lookbook") {
    void renderLookbookGrid();
  }
}

function clearDeleteState() {
  if (!pendingDeleteCard) return;
  const dialog = qs("#deleteDialog");
  pendingDeleteCard.classList.remove("is-longpress");
  dialog.classList.remove("is-visible");
  dialog.setAttribute("aria-hidden", "true");
  pendingDeleteCard = null;
  pendingDeleteMeta = null;
}

function showDeleteDialog(cardEl, meta = null) {
  const dialog = qs("#deleteDialog");
  clearDeleteState();
  pendingDeleteCard = cardEl;
  pendingDeleteMeta = meta;
  cardEl.classList.add("is-longpress");

  const rect = cardEl.getBoundingClientRect();
  dialog.style.left = `${rect.left + rect.width / 2}px`;
  dialog.style.top = `${rect.top}px`;
  dialog.classList.add("is-visible");
  dialog.setAttribute("aria-hidden", "false");
}

async function deletePendingCard() {
  if (!pendingDeleteCard) return;

  const card = pendingDeleteCard;
  const src = card.dataset.src;
  const category = pendingDeleteMeta?.category;
  const onDelete = pendingDeleteMeta?.onDelete;

  clearDeleteState();

  if (typeof onDelete === "function") {
    await Promise.resolve(onDelete(card));
  } else if (src && category) {
    clearLayerIfMatches(category, src);
  }

  if (card.isConnected) {
    card.classList.add("is-deleting");
    setTimeout(() => {
      card.remove();
    }, 180);
  }
}

function setupDeleteDialogHandlers() {
  if (deleteDialogBound) return;
  deleteDialogBound = true;

  const dialog = qs("#deleteDialog");

  dialog.addEventListener("click", (ev) => {
    ev.stopPropagation();
    void deletePendingCard();
  });

  document.addEventListener("click", (ev) => {
    if (!pendingDeleteCard) return;
    if (dialog.contains(ev.target)) return;
    if (pendingDeleteCard.contains(ev.target)) return;
    clearDeleteState();
  });
}

function setupDeleteByDoubleTap(cardEl, meta = null) {
  cardEl.addEventListener("click", (ev) => {
    const now = Date.now();
    const lastTapAt = lastTapAtByCard.get(cardEl) ?? 0;
    lastTapAtByCard.set(cardEl, now);

    if (now - lastTapAt > DOUBLE_TAP_MS) return;

    // 双击进入删除确认，不触发本次“穿衣”
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    showDeleteDialog(cardEl, meta);
  });
}

function createClothingCard({ src, category, fileName = "", isObjectUrl = false, uploadedId = "" }) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "card";
  btn.dataset.category = category;
  btn.dataset.src = src;
  btn.dataset.itemId = uploadedId || createClothingItemId(category, fileName, src, isObjectUrl);
  if (uploadedId) btn.dataset.uploadedId = uploadedId;
  if (fileName && !uploadedId) btn.dataset.builtinFile = fileName;
  if (isObjectUrl) btn.dataset.objectUrl = "1";

  const img = document.createElement("img");
  img.alt = fileName || src.split("/").pop() || `${category}-item`;
  img.loading = "lazy";
  img.decoding = "async";
  img.src = src;
  if (category === "pants") {
    img.classList.add("img-thumbnail-pants");
  }
  btn.appendChild(img);

  setupDeleteByDoubleTap(btn, {
    category,
    onDelete: async () => {
      clearLayerIfMatches(category, src);
      if (uploadedId) {
        uploadedClothesByCategory[category] = (uploadedClothesByCategory[category] || []).filter((it) => it.id !== uploadedId);
        await idbDeleteUploadedCloth(uploadedId);
      } else if (fileName) {
        const rid = removedBuiltinRecordId(category, fileName);
        removedBuiltinKeys.add(rid);
        await idbPutRemovedBuiltinRecord({
          id: rid,
          category,
          fileName,
          removedAt: Date.now(),
        });
      }
      await renderWardrobeView();
      const items = await getValidatedCategoryList(currentActiveCategory);
      renderCards(currentActiveCategory, items);
    },
  });

  btn.addEventListener("click", () => {
    activateCard(btn);
    setLayerImage(category, src);
  });

  return btn;
}

function createNewOutfitCard() {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "card card--new";
  btn.id = "cardNewOutfit";
  btn.setAttribute("aria-label", "添加新素材");

  const wrap = document.createElement("div");
  wrap.className = "new-button";

  const cta = document.createElement("div");
  cta.className = "new-cta";
  cta.setAttribute("aria-hidden", "true");

  const label = document.createElement("div");
  label.className = "new-label";
  label.textContent = "New Outfit";

  wrap.appendChild(cta);
  wrap.appendChild(label);
  btn.appendChild(wrap);

  btn.addEventListener("click", () => {
    qs("#uploadInput").click();
  });

  return btn;
}

function activateCard(cardEl) {
  const category = cardEl.dataset.category;
  const src = cardEl.dataset.src;
  if (!category || !src) return;

  ["#cardGrid", "#wardrobeCardGrid"].forEach((gridSel) => {
    const grid = qso(gridSel);
    if (!grid) return;
    grid.querySelectorAll(`.card[data-category="${category}"]`).forEach((c) => c.classList.remove("is-active"));
    grid.querySelectorAll(`.card[data-category="${category}"]`).forEach((c) => {
      if (c.dataset.src === src) c.classList.add("is-active");
    });
  });
}

function renderCards(category, assetFileNames) {
  const grid = qs("#cardGrid");
  clearDeleteState();

  // Revoke old object URLs when re-rendering this category
  grid.querySelectorAll('.card[data-object-url="1"]').forEach((c) => {
    const src = c.dataset.src;
    if (src) URL.revokeObjectURL(src);
  });

  grid.textContent = "";

  const baseDir = CATEGORY_TO_ASSET_DIR[category];
  assetFileNames.forEach((name) => {
    const src = `${baseDir}${encodeURIComponent(name)}`;
    grid.appendChild(createClothingCard({ src, category, fileName: name }));
  });

  const uploaded = uploadedClothesByCategory[category] || [];
  uploaded.forEach((row) => {
    grid.appendChild(
      createClothingCard({
        src: row.dataUrl,
        category,
        fileName: row.fileName || "uploaded.png",
        uploadedId: row.id,
      })
    );
  });

  // New Outfit card must always be last (append)
  grid.appendChild(createNewOutfitCard());
}

/** 仅同步 Dressing Room 悬浮分类与素材面板（Wardrobe 使用独立横向胶囊） */
function syncDressingCategoryNavOnly(category) {
  document.querySelectorAll("#dressingPage .category-item").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.category === category);
  });
  const assetsPanel = qso("#dressingPage .assets-panel");
  if (assetsPanel) {
    assetsPanel.classList.remove(
      "is-category-tops",
      "is-category-pants",
      "is-category-dresses",
      "is-category-others"
    );
    assetsPanel.classList.add(`is-category-${category}`);
  }
}

function syncWardrobePillUI() {
  document.querySelectorAll(".wardrobe-pill").forEach((pill) => {
    const f = pill.getAttribute("data-wardrobe-filter");
    pill.classList.toggle("is-active", f === wardrobeListFilter);
  });
}

let wardrobePreviewOpen = false;

function closeWardrobePreviewIfOpen() {
  document.querySelectorAll(".wardrobe-preview-backdrop").forEach((el) => el.remove());
  document.querySelectorAll(".wardrobe-preview-frame").forEach((el) => el.remove());
  const wp = qso("#wardrobePage");
  if (wp) wp.style.overflow = "";
  wardrobePreviewOpen = false;
}

/**
 * Wardrobe 卡片点击放大预览：参考稿约 70%×60% 视区居中、#7DBBFF 发光描边、白底；遮罩 20% 黑透明
 */
function openWardrobeCardLightbox(cardEl, imgEl, category, src) {
  closeWardrobePreviewIfOpen();
  const host = qso("#wardrobePage");
  if (!host) return;

  wardrobePreviewOpen = true;
  host.style.overflow = "hidden";

  const backdrop = document.createElement("div");
  backdrop.className = "wardrobe-preview-backdrop";

  const frame = document.createElement("div");
  frame.className = "wardrobe-preview-frame";
  frame.setAttribute("role", "dialog");
  frame.setAttribute("aria-modal", "true");
  frame.setAttribute("aria-label", "服装放大预览");

  const inner = document.createElement("div");
  inner.className = "wardrobe-preview-inner";

  const big = document.createElement("img");
  big.src = src;
  big.alt = imgEl.alt || "";
  big.className = "wardrobe-preview-img";
  big.decoding = "async";
  if (category === "pants") big.classList.add("img-thumbnail-pants");
  if (category === "dresses") big.classList.add("wardrobe-preview-img--dresses");
  if (category === "tops") big.classList.add("wardrobe-preview-img--tops");

  inner.appendChild(big);
  frame.appendChild(inner);
  host.appendChild(backdrop);
  host.appendChild(frame);

  requestAnimationFrame(() => {
    backdrop.classList.add("wardrobe-preview-backdrop--visible");
    frame.classList.add("wardrobe-preview-frame--visible");
  });

  const close = () => {
    if (!backdrop.isConnected) return;
    backdrop.classList.remove("wardrobe-preview-backdrop--visible");
    frame.classList.remove("wardrobe-preview-frame--visible");
    wardrobePreviewOpen = false;
    document.removeEventListener("keydown", onKey);
    window.setTimeout(() => {
      backdrop.remove();
      frame.remove();
      host.style.overflow = "";
    }, 280);
  };

  function onKey(e) {
    if (e.key === "Escape") close();
  }
  document.addEventListener("keydown", onKey);

  backdrop.addEventListener("click", close);
  frame.addEventListener("click", (e) => {
    e.stopPropagation();
    close();
  });
}

/**
 * Wardrobe 资产卡片：右下角粉色 Dislike；无双击删除；点击与 Dressing 同步试穿
 */
function createWardrobeClothingCard({ src, category, fileName = "", uploadedId = "", isBuiltin = true }) {
  const btn = document.createElement("div");
  btn.className = "card card--wardrobe";
  btn.setAttribute("role", "button");
  btn.tabIndex = 0;
  btn.dataset.category = category;
  btn.dataset.src = src;
  if (uploadedId) btn.dataset.uploadedId = uploadedId;
  if (isBuiltin) btn.dataset.builtinFile = fileName;

  const img = document.createElement("img");
  img.alt = fileName || src.split("/").pop() || `${category}-item`;
  img.loading = "lazy";
  img.decoding = "async";
  img.src = src;
  if (category === "pants") img.classList.add("img-thumbnail-pants");
  btn.appendChild(img);

  const dislike = document.createElement("button");
  dislike.type = "button";
  dislike.className = "wardrobe-card__dislike";
  dislike.setAttribute("aria-label", "删除该服装");
  const icon = document.createElement("span");
  icon.className = "wardrobe-card__dislike-icon";
  icon.setAttribute("aria-hidden", "true");
  dislike.appendChild(icon);
  dislike.addEventListener("click", async (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    if (uploadedId) {
      uploadedClothesByCategory[category] = (uploadedClothesByCategory[category] || []).filter((it) => it.id !== uploadedId);
      await idbDeleteUploadedCloth(uploadedId);
    } else if (fileName) {
      const rid = removedBuiltinRecordId(category, fileName);
      removedBuiltinKeys.add(rid);
      await idbPutRemovedBuiltinRecord({
        id: rid,
        category,
        fileName,
        removedAt: Date.now(),
      });
      clearLayerIfMatches(category, src);
    }
    await renderWardrobeView();
    const itemsDressing = await getValidatedCategoryList(currentActiveCategory);
    renderCards(currentActiveCategory, itemsDressing);
  });
  btn.appendChild(dislike);

  const onActivate = () => {
    activateCard(btn);
    setLayerImage(category, src);
    openWardrobeCardLightbox(btn, img, category, src);
  };
  btn.addEventListener("click", (e) => {
    if (e.target.closest(".wardrobe-card__dislike")) return;
    onActivate();
  });
  btn.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onActivate();
    }
  });

  return btn;
}

/**
 * 按 Wardrobe 胶囊筛选渲染大面板：All = 四类合并；单类 = 仅该类
 */
async function renderWardrobeView() {
  const grid = qso("#wardrobeCardGrid");
  if (!grid) return;
  grid.textContent = "";

  const appendCategory = async (cat) => {
    const items = await getValidatedCategoryList(cat);
    const baseDir = CATEGORY_TO_ASSET_DIR[cat];
    items.forEach((name) => {
      const src = `${baseDir}${encodeURIComponent(name)}`;
      grid.appendChild(createWardrobeClothingCard({ src, category: cat, fileName: name, isBuiltin: true }));
    });
    (uploadedClothesByCategory[cat] || []).forEach((row) => {
      grid.appendChild(
        createWardrobeClothingCard({
          src: row.dataUrl,
          category: cat,
          fileName: row.fileName || "uploaded.png",
          uploadedId: row.id,
          isBuiltin: false,
        })
      );
    });
  };

  if (wardrobeListFilter === "all") {
    for (const cat of CATEGORIES) {
      await appendCategory(cat);
    }
  } else if (CATEGORIES.includes(wardrobeListFilter)) {
    await appendCategory(wardrobeListFilter);
  }
}

async function setCategory(category) {
  if (!CATEGORIES.includes(category)) return;

  currentActiveCategory = category;
  syncDressingCategoryNavOnly(category);
  /* Wardrobe 在非「All」筛选时与 Dressing 当前分类对齐 */
  if (wardrobeListFilter !== "all") {
    wardrobeListFilter = category;
    syncWardrobePillUI();
  }

  const items = await getValidatedCategoryList(category);
  renderCards(category, items);
  await renderWardrobeView();
}

async function resyncCurrentCategoryAssets() {
  invalidateMasterInventoryCache();
  if (currentActiveCategory && CATEGORIES.includes(currentActiveCategory)) {
    await setCategory(currentActiveCategory);
  }
}

async function addUploadedClothFromFile(file) {
  const category = currentActiveCategory;
  if (!category || !CATEGORIES.includes(category)) return;

  const dataUrl = await fileToDataUrl(file).catch(() => "");
  if (!dataUrl) return;

  const record = {
    id: `upl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    category,
    fileName: file.name || "uploaded.png",
    dataUrl,
    createdAt: Date.now(),
  };

  await idbSaveUploadedCloth(record);
  uploadedClothesByCategory[category] = [...(uploadedClothesByCategory[category] || []), record];

  const items = await getValidatedCategoryList(category);
  renderCards(category, items);
  await renderWardrobeView();

  const dressingGrid = qs("#cardGrid");
  let newCard = null;
  dressingGrid.querySelectorAll(".card").forEach((c) => {
    if (c.dataset.uploadedId === record.id) newCard = c;
  });
  if (newCard) {
    activateCard(newCard);
    setLayerImage(category, dataUrl);
  }
}

function setupUpload() {
  const input = qs("#uploadInput");
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    await addUploadedClothFromFile(file);
    input.value = "";
  });
}

function setupWardrobeFab() {
  const fab = qso("#wardrobeAddFab");
  const input = qso("#wardrobeUploadInput");
  if (!fab || !input) return;
  fab.addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    if (!file) return;
    await addUploadedClothFromFile(file);
    input.value = "";
  });
}

function setupResetButton() {
  qso("#sparkleReset")?.addEventListener("click", handleReset);
}

function setupWardrobePillNav() {
  document.querySelectorAll(".wardrobe-pill").forEach((pill) => {
    pill.addEventListener("click", () => {
      const f = pill.getAttribute("data-wardrobe-filter");
      if (!f) return;
      wardrobeListFilter = f;
      if (f !== "all" && CATEGORIES.includes(f)) {
        currentActiveCategory = f;
        syncDressingCategoryNavOnly(f);
      }
      syncWardrobePillUI();
      void renderWardrobeView();
    });
  });
  syncWardrobePillUI();
}

function waitForImage(img) {
  if (img.complete && img.naturalWidth > 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onLoad = () => cleanup(resolve);
    const onError = () => cleanup(() => reject(new Error("Image failed to load")));
    const cleanup = (done) => {
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
      done();
    };
    img.addEventListener("load", onLoad, { once: true });
    img.addEventListener("error", onError, { once: true });
  });
}

function getTimestamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** iOS / Android 浏览器（用于 Lookbook 导出等） */
function isMobileTouchBrowser() {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent || "";
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  if (/Android/i.test(ua)) return true;
  if (typeof navigator.maxTouchPoints === "number" && navigator.maxTouchPoints > 1 && /Macintosh/.test(ua)) {
    return true;
  }
  return false;
}

function quadBezier1d(t, p0, p1, p2) {
  const u = 1 - t;
  return u * u * p0 + 2 * u * t * p1 + t * t * p2;
}

/** 取消上一段飞入动画（连点 Save 时避免叠多个 rAF / DOM） */
let cancelPreviousFlyToLookbook = null;

/**
 * Fly-to-Lookbook：微缩略图从 Save 按钮抛物线飞向底栏 LOOKBOOK，并触发图标弹跳
 * @param {string} previewDataUrl PNG data URL
 */
function runFlyToLookbookAnimation(previewDataUrl) {
  return new Promise((resolve) => {
    if (typeof cancelPreviousFlyToLookbook === "function") {
      cancelPreviousFlyToLookbook();
    }

    const saveBtn = qso("#saveOutfit");
    const lookNav = qso('#dressingPage .bottom-nav .bottom-nav__item[data-tab="lookbook"]');
    if (!saveBtn || !lookNav) {
      resolve();
      return;
    }

    const r0 = saveBtn.getBoundingClientRect();
    const r1 = lookNav.getBoundingClientRect();
    const size = 56;
    const x0 = r0.left + r0.width / 2 - size / 2;
    const y0 = r0.top + r0.height / 2 - size / 2;
    const x1 = r1.left + r1.width / 2 - size / 2;
    const y1 = r1.top + r1.height / 2 - size / 2;
    const cx = (x0 + x1) / 2;
    const cy = Math.min(y0, y1) - Math.min(120, Math.abs(y1 - y0) * 0.6);

    const fly = document.createElement("div");
    fly.className = "save-fly-thumb";
    fly.setAttribute("aria-hidden", "true");
    const img = document.createElement("img");
    img.src = previewDataUrl;
    img.alt = "";
    img.draggable = false;
    fly.appendChild(img);
    document.body.appendChild(fly);

    const duration = 620;
    const start = performance.now();
    let rafId = null;
    let bounceTimer = null;

    const finish = () => {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (bounceTimer != null) {
        window.clearTimeout(bounceTimer);
        bounceTimer = null;
      }
      fly.remove();
      cancelPreviousFlyToLookbook = null;
      resolve();
    };

    cancelPreviousFlyToLookbook = () => {
      lookNav.classList.remove("bottom-nav__item--bounce");
      finish();
    };

    function tick(now) {
      const t = Math.min(1, (now - start) / duration);
      const e = 1 - (1 - t) * (1 - t);
      const x = quadBezier1d(e, x0, cx, x1);
      const y = quadBezier1d(e, y0, cy, y1);
      const sc = 1 - 0.55 * e;
      fly.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${sc})`;
      if (t < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
        fly.remove();
        cancelPreviousFlyToLookbook = null;
        lookNav.classList.add("bottom-nav__item--bounce");
        bounceTimer = window.setTimeout(() => {
          bounceTimer = null;
          lookNav.classList.remove("bottom-nav__item--bounce");
          resolve();
        }, 520);
      }
    }

    fly.style.width = `${size}px`;
    fly.style.height = `${size}px`;
    fly.style.transform = `translate3d(${x0}px, ${y0}px, 0) scale(1)`;
    rafId = requestAnimationFrame(tick);
  });
}

/** 串行化 Save，避免连点导致多段合成/IDB/动画叠加卡死 */
let saveQueueTail = Promise.resolve();

/** Dressing Room Save：仅写入 IndexedDB saved_looks + 飞入动画，不触发系统下载/分享 */
async function handleSave() {
  saveQueueTail = saveQueueTail.then(() => performSaveOutfit());
  return saveQueueTail;
}

async function performSaveOutfit() {
  const base = qs(".base-model");
  const pants = qs(".pants-layer");
  const dresses = qs(".dresses-layer");
  const tops = qs(".tops-layer");
  const others = qs(".others-layer");

  await waitForImage(base);

  const canvas = document.createElement("canvas");
  canvas.width = base.naturalWidth;
  canvas.height = base.naturalHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.drawImage(base, 0, 0, canvas.width, canvas.height);

  const layers = [pants, dresses, tops, others];
  for (const layer of layers) {
    const src = layer.getAttribute("src");
    if (!src) continue;
    await waitForImage(layer);
    ctx.drawImage(layer, 0, 0, canvas.width, canvas.height);
  }

  const previewDataUrl = canvas.toDataURL("image/png");
  const snapshot = getCurrentLookSnapshot(previewDataUrl);

  await idbPutSavedLook(snapshot);
  await idbTrimSavedLooks(120);

  if (document.querySelector(".app")?.getAttribute("data-page") === "lookbook") {
    await renderLookbookGrid();
  }

  await runFlyToLookbookAnimation(previewDataUrl);
}

function setupSaveButton() {
  const btn = qs("#saveOutfit");
  btn.addEventListener("click", () => {
    handleSave().catch(() => {
      // swallow; user can retry
    });
  });
}

function getStoredValue(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function setStoredValue(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function removeStoredValue(key) {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

function getStoredList(key) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function setStoredList(key, list) {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // ignore
  }
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsDataURL(file);
  });
}

function activateCardInGrid(grid, cardEl) {
  grid.querySelectorAll(".card").forEach((c) => c.classList.remove("is-active"));
  cardEl.classList.add("is-active");
}

function createSettingsCard({ src, grid, isActive, onSelect, onDelete, isCustom = false }) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "card";
  card.dataset.src = src;
  if (isCustom) card.dataset.custom = "1";
  if (isActive) card.classList.add("is-active");

  const img = document.createElement("img");
  img.alt = "asset card";
  img.loading = "lazy";
  img.decoding = "async";
  img.src = src;
  card.appendChild(img);

  setupDeleteByDoubleTap(card, {
    onDelete: () => {
      onDelete?.(src);
    },
  });

  card.addEventListener("click", () => {
    activateCardInGrid(grid, card);
    onSelect?.(src);
  });

  return card;
}

function createSettingsNewCard({ kind, onClick }) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "card card--new settings-card--new";
  card.id = kind === "background" ? "cardNewBackground" : "cardNewModel";
  card.setAttribute("aria-label", kind === "background" ? "添加新背景" : "添加新模特");

  const wrap = document.createElement("div");
  wrap.className = "new-button";
  const cta = document.createElement("div");
  cta.className = "new-cta";
  cta.setAttribute("aria-hidden", "true");
  const label = document.createElement("div");
  label.className = "new-label";
  label.textContent = kind === "background" ? "New Background" : "New Model";

  wrap.appendChild(cta);
  wrap.appendChild(label);
  card.appendChild(wrap);
  card.addEventListener("click", onClick);
  return card;
}

let lookbookLightboxOpen = false;

const LOOKBOOK_LONGPRESS_MS = 520;

/** Lookbook 大图导出：桌面走 download；移动端优先新标签打开图片页以便长按保存 */
async function exportLookbookImageToDevice(previewSrc) {
  const filename = `lookbook-${getTimestamp()}.png`;
  let blob;
  try {
    const res = await fetch(previewSrc);
    blob = await res.blob();
  } catch {
    return;
  }
  const url = URL.createObjectURL(blob);
  if (!isMobileTouchBrowser()) {
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2500);
    return;
  }
  let w = window.open(url, "_blank", "noopener,noreferrer");
  if (w) {
    window.setTimeout(() => URL.revokeObjectURL(url), 180000);
    return;
  }
  // 直接打开 Blob 图片被拦截时：用带文案的 HTML 页承载同一 Blob URL，便于长按保存
  const guideHtml = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>保存图片</title><style>body{margin:0;background:#1a1a1a;color:#fff;font-family:system-ui,sans-serif;text-align:center;padding:16px;}img{max-width:100%;height:auto;border-radius:12px;border:2px solid #ff7eb3;box-shadow:0 4px 16px rgba(255,126,179,.4);}p{margin:0 0 12px;font-size:15px;}</style></head><body><p>请长按图片，选择「存储到照片」</p><img src="${url.replace(/"/g, "&quot;")}" alt=""/></body></html>`;
  const guideBlob = new Blob([guideHtml], { type: "text/html;charset=utf-8" });
  const guideUrl = URL.createObjectURL(guideBlob);
  w = window.open(guideUrl, "_blank", "noopener,noreferrer");
  if (w) {
    window.setTimeout(() => URL.revokeObjectURL(guideUrl), 120000);
    window.setTimeout(() => URL.revokeObjectURL(url), 120000);
    return;
  }
  URL.revokeObjectURL(guideUrl);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2500);
}

function bindLookbookLongPressSave(imgEl, previewSrc) {
  let timer = null;
  const start = () => {
    timer = window.setTimeout(() => {
      timer = null;
      void exportLookbookImageToDevice(previewSrc);
    }, LOOKBOOK_LONGPRESS_MS);
  };
  const cancel = () => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
  };
  imgEl.addEventListener("touchstart", start, { passive: true });
  imgEl.addEventListener("touchend", cancel);
  imgEl.addEventListener("touchcancel", cancel);
  imgEl.addEventListener("touchmove", cancel);
  imgEl.addEventListener("mousedown", start);
  imgEl.addEventListener("mouseup", cancel);
  imgEl.addEventListener("mouseleave", cancel);
}

/**
 * Lookbook 大图预览：白底画框 + 右下角圆形 Save（与 Dressing Room 同款）与长按导出；仅点击遮罩关闭
 */
function openLookbookLightbox(card, imgEl, previewSrc) {
  if (lookbookLightboxOpen) return;
  lookbookLightboxOpen = true;
  const prevOverflow = document.body.style.overflow;
  document.body.dataset.prevOverflow = prevOverflow;
  document.body.style.overflow = "hidden";

  const rect = imgEl.getBoundingClientRect();
  const backdrop = document.createElement("div");
  backdrop.className = "lookbook-lightbox";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "穿搭大图预览");

  const frame = document.createElement("div");
  frame.className = "lookbook-lightbox__frame";

  const inner = document.createElement("div");
  inner.className = "lookbook-lightbox__inner";

  const imgBox = document.createElement("div");
  imgBox.className = "lookbook-lightbox__imgbox";

  const clone = document.createElement("img");
  clone.src = previewSrc;
  clone.className = "lookbook-lightbox__img";
  clone.alt = "";
  clone.decoding = "async";
  clone.draggable = false;

  const saveBtn = document.createElement("button");
  saveBtn.type = "button";
  saveBtn.className = "save-button lookbook-lightbox__save-fab";
  saveBtn.textContent = "Save";
  saveBtn.setAttribute("aria-label", "保存到系统相册");

  imgBox.appendChild(clone);
  inner.appendChild(imgBox);
  inner.appendChild(saveBtn);
  frame.appendChild(inner);

  bindLookbookLongPressSave(clone, previewSrc);
  saveBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    void exportLookbookImageToDevice(previewSrc);
  });

  Object.assign(frame.style, {
    position: "fixed",
    zIndex: "3001",
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    boxSizing: "border-box",
    pointerEvents: "auto",
  });

  document.body.appendChild(backdrop);
  document.body.appendChild(frame);

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const pad = 20;
  const innerPad = 12;

  const runOpen = () => {
    const nw = clone.naturalWidth || rect.width;
    const nh = clone.naturalHeight || rect.height;
    const maxImgW = Math.min(vw - pad * 2 - innerPad * 2, 360);
    const maxImgH = Math.min(vh - pad * 2 - innerPad * 2, 520);
    const scale = Math.min(maxImgW / nw, maxImgH / nh, 1);
    const tw = nw * scale;
    const th = nh * scale;
    const frameW = tw + innerPad * 2;
    const frameH = th + innerPad * 2;
    const cx = (vw - frameW) / 2;
    const cy = (vh - frameH) / 2;

    requestAnimationFrame(() => {
      frame.style.transition =
        "left 0.38s cubic-bezier(0.22, 1, 0.36, 1), top 0.38s cubic-bezier(0.22, 1, 0.36, 1), width 0.38s cubic-bezier(0.22, 1, 0.36, 1), height 0.38s cubic-bezier(0.22, 1, 0.36, 1), box-shadow 0.38s ease";
      frame.style.left = `${cx}px`;
      frame.style.top = `${cy}px`;
      frame.style.width = `${frameW}px`;
      frame.style.height = `${frameH}px`;
      backdrop.classList.add("lookbook-lightbox--visible");
    });
  };

  if (clone.complete && clone.naturalWidth) {
    runOpen();
  } else {
    clone.addEventListener("load", runOpen, { once: true });
    clone.addEventListener(
      "error",
      () => {
        lookbookLightboxOpen = false;
        document.body.style.overflow = document.body.dataset.prevOverflow || "";
        delete document.body.dataset.prevOverflow;
        backdrop.remove();
        frame.remove();
      },
      { once: true }
    );
  }

  const close = () => {
    if (!lookbookLightboxOpen) return;
    const r2 = imgEl.getBoundingClientRect();
    frame.style.transition =
      "left 0.36s cubic-bezier(0.22, 1, 0.36, 1), top 0.36s cubic-bezier(0.22, 1, 0.36, 1), width 0.36s cubic-bezier(0.22, 1, 0.36, 1), height 0.36s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.36s ease";
    frame.style.left = `${r2.left}px`;
    frame.style.top = `${r2.top}px`;
    frame.style.width = `${r2.width}px`;
    frame.style.height = `${r2.height}px`;
    backdrop.classList.remove("lookbook-lightbox--visible");

    window.setTimeout(() => {
      lookbookLightboxOpen = false;
      document.body.style.overflow = document.body.dataset.prevOverflow || "";
      delete document.body.dataset.prevOverflow;
      backdrop.remove();
      frame.remove();
      document.removeEventListener("keydown", onKey);
    }, 400);
  };

  function onKey(e) {
    if (e.key === "Escape") close();
  }
  document.addEventListener("keydown", onKey);

  backdrop.addEventListener("click", close);
}

function createLookbookCard(look, grid) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "lookbook-card";
  card.dataset.lookId = look.id;

  const img = document.createElement("img");
  img.alt = `look-${new Date(look.createdAt).toISOString()}`;
  img.loading = "lazy";
  img.decoding = "async";
  img.src = look.preview || look.modelSrc || DEFAULT_MODEL_SRC;
  card.appendChild(img);

  const dislike = document.createElement("button");
  dislike.type = "button";
  dislike.className = "lookbook-card__dislike";
  dislike.setAttribute("aria-label", "Delete look");
  const dislikeIcon = document.createElement("img");
  dislikeIcon.src = "/assets/icons/Icon-Button-Dislike.svg";
  dislikeIcon.alt = "";
  dislikeIcon.setAttribute("aria-hidden", "true");
  dislike.classList.add("lookbook-card__dislike-btn");
  dislike.appendChild(dislikeIcon);
  dislike.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const ok = window.confirm("Delete this look?");
    if (!ok) return;
    void (async () => {
      await idbDeleteSavedLook(look.id);
      card.classList.add("is-deleting");
      setTimeout(() => {
        card.remove();
      }, 180);
    })();
  });
  card.appendChild(dislike);

  card.addEventListener("click", () => {
    grid.querySelectorAll(".lookbook-card").forEach((el) => el.classList.remove("is-active"));
    card.classList.add("is-active");
    openLookbookLightbox(card, img, look.preview || look.modelSrc || DEFAULT_MODEL_SRC);
  });

  return card;
}

async function renderLookbookGrid() {
  const grid = qs("#lookbookGrid");
  grid.textContent = "";
  const looks = (await getSavedLooks()).sort((a, b) => b.createdAt - a.createdAt);
  looks.forEach((look) => {
    grid.appendChild(createLookbookCard(look, grid));
  });
}

async function renderBackgroundGrid() {
  const grid = qs("#backgroundGrid");
  clearDeleteState();
  grid.textContent = "";

  const selected = getStoredValue(STORAGE_KEY_BG);
  const files = await fetchAssetList(BACKGROUNDS_DIR, FALLBACK_BACKGROUNDS);
  const builtIn = files.map((name) => `${BACKGROUNDS_DIR}${name}`);
  const custom = getStoredList(STORAGE_KEY_CUSTOM_BACKGROUNDS);
  const all = [...builtIn, ...custom];

  all.forEach((src) => {
    const isCustom = src.startsWith("data:");
    const card = createSettingsCard({
      src,
      grid,
      isActive: src === selected,
      isCustom,
      onSelect: (value) => {
        applyAppBackground(value);
        setStoredValue(STORAGE_KEY_BG, value);
      },
      onDelete: (value) => {
        if (isCustom) {
          const next = getStoredList(STORAGE_KEY_CUSTOM_BACKGROUNDS).filter((v) => v !== value);
          setStoredList(STORAGE_KEY_CUSTOM_BACKGROUNDS, next);
        }
        if (getStoredValue(STORAGE_KEY_BG) === value) {
          removeStoredValue(STORAGE_KEY_BG);
          applyAppBackground("");
        }
      },
    });
    grid.appendChild(card);
  });

  grid.appendChild(
    createSettingsNewCard({
      kind: "background",
      onClick: () => qs("#backgroundUploadInput").click(),
    })
  );
}

async function renderModelGrid() {
  const grid = qs("#modelGrid");
  clearDeleteState();
  grid.textContent = "";

  const selected = getStoredValue(STORAGE_KEY_MODEL);
  const files = await fetchAssetList(MODELS_DIR, FALLBACK_MODELS);
  const builtIn = files.map((name) => `${MODELS_DIR}${name}`);
  const custom = getStoredList(STORAGE_KEY_CUSTOM_MODELS);
  const all = [...builtIn, ...custom];

  all.forEach((src) => {
    const isCustom = src.startsWith("data:");
    const card = createSettingsCard({
      src,
      grid,
      isActive: src === selected,
      isCustom,
      onSelect: (value) => {
        applyBaseModel(value);
        setStoredValue(STORAGE_KEY_MODEL, value);
      },
      onDelete: (value) => {
        if (isCustom) {
          const next = getStoredList(STORAGE_KEY_CUSTOM_MODELS).filter((v) => v !== value);
          setStoredList(STORAGE_KEY_CUSTOM_MODELS, next);
        }
        if (getStoredValue(STORAGE_KEY_MODEL) === value) {
          removeStoredValue(STORAGE_KEY_MODEL);
          applyBaseModel(DEFAULT_MODEL_SRC);
        }
      },
    });
    grid.appendChild(card);
  });

  grid.appendChild(
    createSettingsNewCard({
      kind: "model",
      onClick: () => qs("#modelUploadInput").click(),
    })
  );
}

function applyPersistedThemeAndModel() {
  const bg = getStoredValue(STORAGE_KEY_BG);
  const model = getStoredValue(STORAGE_KEY_MODEL);
  if (bg) applyAppBackground(bg);
  if (model) applyBaseModel(model);
}

function syncAllBottomNavsActiveTab(tab) {
  document.querySelectorAll(".bottom-nav").forEach((nav) => {
    nav.querySelectorAll(".bottom-nav__item").forEach((b) => {
      b.classList.toggle("is-active", b.dataset.tab === tab);
    });
  });
}

/**
 * 全局唯一页面切换：1) 隐藏所有页面 section 2) 显示目标页 3) 更新底部导航激活态
 * @param {"dressing-room"|"lookbook"|"wardrobe"|"settings"} pageId
 */
function showPage(pageId) {
  closeWardrobePreviewIfOpen();

  const allowed = new Set(["dressing-room", "lookbook", "wardrobe", "settings"]);
  const pageName = allowed.has(pageId) ? pageId : "dressing-room";

  const dressingPage = qs("#dressingPage");
  const lookbookPage = qs("#lookbookPage");
  const wardrobePage = qs("#wardrobePage");
  const settingsPage = qs("#settingsPage");

  [dressingPage, lookbookPage, wardrobePage, settingsPage].forEach((page) => {
    page.classList.add("is-hidden");
    page.classList.remove("is-active");
  });

  let dataPageAttr = "dressing-room";
  let bottomTab = "dressing-room";

  if (pageName === "settings") {
    settingsPage.classList.remove("is-hidden");
    settingsPage.classList.add("is-active");
    renderBackgroundGrid();
    renderModelGrid();
    dataPageAttr = "settings";
    bottomTab = "dressing-room";
  } else if (pageName === "lookbook") {
    lookbookPage.classList.remove("is-hidden");
    lookbookPage.classList.add("is-active");
    void renderLookbookGrid().catch(() => {});
    dataPageAttr = "lookbook";
    bottomTab = "lookbook";
  } else if (pageName === "wardrobe") {
    wardrobePage.classList.remove("is-hidden");
    wardrobePage.classList.add("is-active");
    syncWardrobePillUI();
    void renderWardrobeView();
    dataPageAttr = "wardrobe";
    bottomTab = "wardrobe";
  } else {
    dressingPage.classList.remove("is-hidden");
    dressingPage.classList.add("is-active");
    dataPageAttr = "dressing-room";
    bottomTab = "dressing-room";
  }

  syncAllBottomNavsActiveTab(bottomTab);
  document.querySelector(".app")?.setAttribute("data-page", dataPageAttr);
  clearDeleteState();
}

/**
 * 一次性绑定全局导航：底栏用 onclick 覆盖式绑定，避免重复 addEventListener；
 * Settings 返回键先 clone 再绑定，清除历史监听器。
 */
function setupAppNavigation() {
  const navIds = ["#dressingPage .bottom-nav", "#lookbookBottomNav", "#wardrobeBottomNav", "#settingsBottomNav"];
  navIds.forEach((sel) => {
    const nav = qso(sel);
    if (!nav) return;
    nav.querySelectorAll(".bottom-nav__item").forEach((btn) => {
      btn.onclick = () => {
        const tab = btn.dataset.tab;
        if (tab === "lookbook") showPage("lookbook");
        else if (tab === "wardrobe") showPage("wardrobe");
        else showPage("dressing-room");
      };
    });
  });

  const settingsBtn = qso("#settingsButton");
  if (settingsBtn) settingsBtn.onclick = () => showPage("settings");

  const wardrobeSettingsBtn = qso("#wardrobeSettingsButton");
  if (wardrobeSettingsBtn) wardrobeSettingsBtn.onclick = () => showPage("settings");

  const lookLeft = qso("#lookbookButtonLeft");
  if (lookLeft) lookLeft.onclick = () => showPage("dressing-room");

  const lookRight = qso("#lookbookButtonRight");
  if (lookRight) lookRight.onclick = () => showPage("wardrobe");

  const wardrobeBack = qso("#wardrobeBackButton");
  if (wardrobeBack) wardrobeBack.onclick = () => showPage("lookbook");
}

function setupSettingsUpload() {
  const bgInput = qso("#backgroundUploadInput");
  const modelInput = qso("#modelUploadInput");
  if (!bgInput || !modelInput) return;

  bgInput.addEventListener("change", async () => {
    const file = bgInput.files?.[0];
    if (!file) return;
    const dataUrl = await fileToDataUrl(file).catch(() => "");
    if (!dataUrl) return;
    const current = getStoredList(STORAGE_KEY_CUSTOM_BACKGROUNDS);
    setStoredList(STORAGE_KEY_CUSTOM_BACKGROUNDS, [...current, dataUrl]);
    setStoredValue(STORAGE_KEY_BG, dataUrl);
    applyAppBackground(dataUrl);
    await renderBackgroundGrid();
    bgInput.value = "";
  });

  modelInput.addEventListener("change", async () => {
    const file = modelInput.files?.[0];
    if (!file) return;
    const dataUrl = await fileToDataUrl(file).catch(() => "");
    if (!dataUrl) return;
    const current = getStoredList(STORAGE_KEY_CUSTOM_MODELS);
    setStoredList(STORAGE_KEY_CUSTOM_MODELS, [...current, dataUrl]);
    setStoredValue(STORAGE_KEY_MODEL, dataUrl);
    applyBaseModel(dataUrl);
    await renderModelGrid();
    modelInput.value = "";
  });
}

function setupCategoryNav() {
  document.querySelectorAll("#dressingPage .category-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const category = btn.dataset.category;
      if (category) void setCategory(category);
    });
  });
}

async function init() {
  normalizeAssetUrlsForFileProtocol();
  applyPersistedThemeAndModel();
  await loadUploadedClothesFromDB();
  await migrateLooksFromLocalStorageToIdb();
  await pruneLooksWithMissingAssetLayers();
  setupDeleteDialogHandlers();
  // 核心 Dressing Room 功能优先启动，避免可选页面异常影响主流程
  setupCategoryNav();
  setupUpload();
  setupWardrobeFab();
  wardrobeListFilter = "all";
  setupWardrobePillNav();
  currentActiveCategory = "tops";
  await setCategory("tops");
  setupAppNavigation();
  setupResetButton();
  setupSaveButton();
  setupSettingsUpload();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    resyncCurrentCategoryAssets().catch(() => {});
    pruneLooksWithMissingAssetLayers().catch(() => {});
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    init().catch(() => {
      // keep app usable even if init partially fails
    });
  });
} else {
  init().catch(() => {
    // keep app usable even if init partially fails
  });
}

