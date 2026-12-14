/**
 * CrispScan Studio — IndexedDB wrapper.
 * Stores folders, documents, page image blobs, and OCR text.
 * Image payloads stay in IndexedDB (never localStorage).
 */

const DB_NAME = "CrispScanStudio";
const DB_VERSION = 1;

const STORES = {
  folders: "folders",
  documents: "documents",
  pages: "pages",
  meta: "meta",
};

export const ROOT_FOLDER_ID = "root";

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
  });
}

let dbPromise = null;

function openDatabase() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORES.folders)) {
          db.createObjectStore(STORES.folders, { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains(STORES.documents)) {
          const docs = db.createObjectStore(STORES.documents, { keyPath: "id" });
          docs.createIndex("folderId", "folderId", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.pages)) {
          const pages = db.createObjectStore(STORES.pages, { keyPath: "id" });
          pages.createIndex("documentId", "documentId", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORES.meta)) {
          db.createObjectStore(STORES.meta, { keyPath: "key" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => {
        dbPromise = null;
        reject(request.error);
      };
    });
  }
  return dbPromise;
}

async function withStore(storeName, mode, fn) {
  const db = await openDatabase();
  const tx = db.transaction(storeName, mode);
  const store = tx.objectStore(storeName);
  const result = await fn(store);
  await transactionDone(tx);
  return result;
}

function getAll(storeName) {
  return withStore(storeName, "readonly", (store) => requestToPromise(store.getAll()));
}

function getById(storeName, id) {
  return withStore(storeName, "readonly", (store) => requestToPromise(store.get(id)));
}

function putRecord(storeName, record) {
  return withStore(storeName, "readwrite", (store) => requestToPromise(store.put(record)));
}

function deleteById(storeName, id) {
  return withStore(storeName, "readwrite", (store) => requestToPromise(store.delete(id)));
}

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return `id-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export async function ensureRoot() {
  const existing = await getById(STORES.folders, ROOT_FOLDER_ID);
  if (!existing) {
    await putRecord(STORES.folders, {
      id: ROOT_FOLDER_ID,
      name: "Root",
      createdAt: Date.now(),
    });
  }
}

export function listFolders() {
  return getAll(STORES.folders);
}

export function listDocuments() {
  return getAll(STORES.documents);
}

export function listPages() {
  return getAll(STORES.pages);
}

export function getDocument(id) {
  return getById(STORES.documents, id);
}

export function getPage(id) {
  return getById(STORES.pages, id);
}

export async function getMeta(key) {
  const row = await getById(STORES.meta, key);
  return row ? row.value : undefined;
}

export function setMeta(key, value) {
  return putRecord(STORES.meta, { key, value });
}

export function saveFolder(folder) {
  return putRecord(STORES.folders, folder);
}

export function saveDocument(doc) {
  return putRecord(STORES.documents, doc);
}

export function savePage(page) {
  return putRecord(STORES.pages, page);
}

export async function pagesForDocument(documentId) {
  const pages = await listPages();
  return pages
    .filter((page) => page.documentId === documentId)
    .sort((a, b) => a.sortIndex - b.sortIndex || a.createdAt - b.createdAt);
}

export async function deletePage(id) {
  await deleteById(STORES.pages, id);
}

export async function deleteDocument(id) {
  const pages = await pagesForDocument(id);
  for (const page of pages) {
    await deleteById(STORES.pages, page.id);
  }
  await deleteById(STORES.documents, id);
}

export function removeDocumentRecord(id) {
  return deleteById(STORES.documents, id);
}

export async function deleteFolder(id) {
  if (id === ROOT_FOLDER_ID) {
    throw new Error("The Root folder cannot be deleted.");
  }
  const docs = await listDocuments();
  for (const doc of docs) {
    if (doc.folderId === id) {
      doc.folderId = ROOT_FOLDER_ID;
      doc.updatedAt = Date.now();
      await saveDocument(doc);
    }
  }
  await deleteById(STORES.folders, id);
}

export async function reorderPages(documentId, orderedIds) {
  const pages = await pagesForDocument(documentId);
  const byId = new Map(pages.map((page) => [page.id, page]));
  for (let index = 0; index < orderedIds.length; index += 1) {
    const page = byId.get(orderedIds[index]);
    if (!page) continue;
    page.sortIndex = index;
    await savePage(page);
  }
}

export async function searchDocuments(query) {
  const needle = query.trim().toLowerCase();
  const docs = await listDocuments();
  if (!needle) return docs;
  const pages = await listPages();
  const matched = new Set();
  for (const page of pages) {
    if ((page.ocrText || "").toLowerCase().includes(needle)) {
      matched.add(page.documentId);
    }
  }
  return docs.filter(
    (doc) => doc.title.toLowerCase().includes(needle) || matched.has(doc.id)
  );
}

async function clearStore(storeName) {
  return withStore(storeName, "readwrite", (store) => requestToPromise(store.clear()));
}

export async function replaceWorkspace({ folders, documents, pages }) {
  await clearStore(STORES.pages);
  await clearStore(STORES.documents);
  await clearStore(STORES.folders);
  for (const folder of folders) await saveFolder(folder);
  await ensureRoot();
  for (const doc of documents) await saveDocument(doc);
  for (const page of pages) await savePage(page);
  await setMeta("seeded", true);
}

export async function mergeWorkspace({ folders, documents, pages }) {
  const folderMap = new Map();
  for (const folder of folders) {
    if (folder.id === ROOT_FOLDER_ID) {
      folderMap.set(folder.id, ROOT_FOLDER_ID);
      continue;
    }
    const nextId = uid();
    folderMap.set(folder.id, nextId);
    await saveFolder({ ...folder, id: nextId, createdAt: Date.now() });
  }
  const docMap = new Map();
  for (const doc of documents) {
    const nextId = uid();
    docMap.set(doc.id, nextId);
    await saveDocument({
      ...doc,
      id: nextId,
      folderId: folderMap.get(doc.folderId) || ROOT_FOLDER_ID,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  }
  for (const page of pages) {
    const documentId = docMap.get(page.documentId);
    if (!documentId) continue;
    await savePage({
      ...page,
      id: uid(),
      documentId,
      createdAt: Date.now(),
    });
  }
}

function canvasToBlob(canvas, type = "image/jpeg", quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not encode image"))),
      type,
      quality
    );
  });
}

function wrapLines(ctx, lines, x, y, maxWidth, lineHeight) {
  for (const raw of lines) {
    const words = raw.split(" ");
    let line = "";
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && line) {
        ctx.fillText(line, x, y);
        line = word;
        y += lineHeight;
      } else {
        line = test;
      }
    }
    ctx.fillText(line, x, y);
    y += lineHeight;
  }
  return y;
}

function makeSampleCanvas(painter) {
  const canvas = document.createElement("canvas");
  canvas.width = 1100;
  canvas.height = 1500;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#c5ced8";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#f7f4ee";
  ctx.shadowColor = "rgba(20, 30, 40, 0.18)";
  ctx.shadowBlur = 28;
  ctx.fillRect(78, 70, 944, 1360);
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "#9aa6b4";
  ctx.lineWidth = 3;
  ctx.strokeRect(78, 70, 944, 1360);
  painter(ctx);
  return canvas;
}

function paintInvoice(ctx) {
  ctx.fillStyle = "#1e3a5f";
  ctx.fillRect(110, 100, 880, 92);
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 42px Segoe UI, sans-serif";
  ctx.fillText("CrispScan Studio", 136, 158);
  ctx.font = "22px Segoe UI, sans-serif";
  ctx.fillText("INVOICE  CS-2041", 700, 158);
  ctx.fillStyle = "#1a2332";
  ctx.font = "600 28px Segoe UI, sans-serif";
  ctx.fillText("Northwind Paper Co.", 136, 260);
  ctx.font = "22px Segoe UI, sans-serif";
  ctx.fillStyle = "#334155";
  wrapLines(
    ctx,
    [
      "Bill to: Harbor Library, 18 Dock Street",
      "Date: 14 Dec 2026    Terms: Due on receipt",
      "",
      "Archival scan folders .............. 128.00",
      "Color proof pages ..................  64.50",
      "Desk delivery ......................  12.00",
      "",
      "Subtotal 204.50    Tax 0.00",
      "Amount due  USD 204.50",
      "",
      "Thank you for keeping records sharp.",
    ],
    136,
    320,
    820,
    40
  );
  ctx.strokeStyle = "#2f6fed";
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(860, 1120, 78, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = "#2f6fed";
  ctx.font = "700 26px Segoe UI, sans-serif";
  ctx.fillText("PAID", 824, 1130);
}

function paintMemo(ctx) {
  ctx.fillStyle = "#1e3a5f";
  ctx.font = "700 40px Microsoft YaHei, Segoe UI, sans-serif";
  ctx.fillText("项目备忘", 136, 180);
  ctx.font = "28px Microsoft YaHei, Segoe UI, sans-serif";
  ctx.fillStyle = "#1a2332";
  const lines = [
    "会议：扫描工作区验收",
    "日期：2026年12月14日",
    "",
    "1. 导入照片或 PDF，对齐四角。",
    "2. 使用 Clear 模式漂白纸张背景。",
    "3. 中文 OCR 后校对，再导出 PDF。",
    "",
    "备注：原图保存在本机 IndexedDB，",
    "可随时重新裁剪与滤镜。",
  ];
  let y = 260;
  for (const line of lines) {
    ctx.fillText(line, 136, y);
    y += 52;
  }
  ctx.strokeStyle = "#d4a017";
  ctx.lineWidth = 4;
  ctx.strokeRect(136, 980, 760, 180);
  ctx.font = "26px Microsoft YaHei, Segoe UI, sans-serif";
  ctx.fillStyle = "#8a5a00";
  ctx.fillText("印章区  ·  已复核", 170, 1080);
}

function paintReceipt(ctx) {
  ctx.fillStyle = "#1a2332";
  ctx.font = "700 36px Segoe UI, sans-serif";
  ctx.fillText("LUMEN CAFE", 136, 180);
  ctx.font = "22px Segoe UI, sans-serif";
  ctx.fillStyle = "#334155";
  wrapLines(
    ctx,
    [
      "Receipt  88421     14 Dec 2026  08:14",
      "Server: Mira",
      "",
      "Oat latte                 4.80",
      "Citrus bun                3.20",
      "Sparkling water           2.10",
      "",
      "Subtotal                 10.10",
      "Service                   1.00",
      "Total                    11.10",
      "",
      "Card payment approved",
      "Gracias por su visita.",
    ],
    136,
    250,
    800,
    42
  );
}

const SAMPLES = [
  {
    title: "Studio Invoice CS-2041",
    paint: paintInvoice,
    ocrText:
      "CrispScan Studio INVOICE CS-2041 Northwind Paper Co. Bill to Harbor Library Amount due USD 204.50 Thank you for keeping records sharp. PAID",
    ocrLang: "eng",
  },
  {
    title: "项目备忘",
    paint: paintMemo,
    ocrText:
      "项目备忘 会议：扫描工作区验收 日期：2026年12月14日 导入照片或 PDF 使用 Clear 模式 中文 OCR 原图保存在本机 IndexedDB",
    ocrLang: "chi_sim",
  },
  {
    title: "Lumen Cafe Receipt",
    paint: paintReceipt,
    ocrText:
      "LUMEN CAFE Receipt 88421 Oat latte Citrus bun Total 11.10 Card payment approved Gracias por su visita.",
    ocrLang: "spa",
  },
];

async function seedDemoDocuments() {
  for (const sample of SAMPLES) {
    const canvas = makeSampleCanvas(sample.paint);
    const blob = await canvasToBlob(canvas, "image/jpeg", 0.9);
    const docId = uid();
    const now = Date.now();
    await saveDocument({
      id: docId,
      folderId: ROOT_FOLDER_ID,
      title: sample.title,
      createdAt: now,
      updatedAt: now,
    });
    await savePage({
      id: uid(),
      documentId: docId,
      sortIndex: 0,
      rawBlob: blob,
      croppedBlob: blob,
      processedBlob: blob,
      corners: [
        { x: 78, y: 70 },
        { x: 1022, y: 70 },
        { x: 1022, y: 1430 },
        { x: 78, y: 1430 },
      ],
      filterName: "original",
      intensity: 100,
      ocrText: sample.ocrText,
      ocrLang: sample.ocrLang,
      width: canvas.width,
      height: canvas.height,
      createdAt: now,
    });
  }
}

export async function initDatabase() {
  await openDatabase();
  await ensureRoot();
  const seeded = await getMeta("seeded");
  if (!seeded) {
    const docs = await listDocuments();
    if (docs.length === 0) {
      await seedDemoDocuments();
    }
    await setMeta("seeded", true);
  }
}
