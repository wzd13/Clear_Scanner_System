/**
 * CrispScan Studio — full workspace backup as a ZIP archive.
 * manifest.json + JSON records + image blobs.
 */

import {
  listFolders,
  listDocuments,
  listPages,
  replaceWorkspace,
  mergeWorkspace,
} from "./db.js";
import { downloadBlob } from "./exporter.js";

const APP_NAME = "CrispScan Studio";
const BACKUP_VERSION = 1;

function clonePageMeta(page) {
  return {
    id: page.id,
    documentId: page.documentId,
    sortIndex: page.sortIndex,
    corners: page.corners || null,
    filterName: page.filterName || "original",
    intensity: page.intensity ?? 100,
    ocrText: page.ocrText || "",
    ocrLang: page.ocrLang || "eng",
    width: page.width || 0,
    height: page.height || 0,
    createdAt: page.createdAt || Date.now(),
    files: {
      raw: `images/${page.id}/raw.jpg`,
      cropped: `images/${page.id}/cropped.jpg`,
      processed: `images/${page.id}/processed.jpg`,
    },
  };
}

export async function exportBackup() {
  if (!window.JSZip) throw new Error("JSZip failed to load.");
  const zip = new window.JSZip();
  const folders = await listFolders();
  const documents = await listDocuments();
  const pages = await listPages();
  const meta = pages.map(clonePageMeta);
  zip.file(
    "manifest.json",
    JSON.stringify(
      {
        app: APP_NAME,
        version: BACKUP_VERSION,
        exportedAt: new Date().toISOString(),
        counts: {
          folders: folders.length,
          documents: documents.length,
          pages: pages.length,
        },
      },
      null,
      2
    )
  );
  zip.file("folders.json", JSON.stringify(folders));
  zip.file("documents.json", JSON.stringify(documents));
  zip.file("pages.json", JSON.stringify(meta));
  for (const page of pages) {
    const info = meta.find((row) => row.id === page.id);
    if (page.rawBlob) zip.file(info.files.raw, page.rawBlob);
    if (page.croppedBlob) zip.file(info.files.cropped, page.croppedBlob);
    if (page.processedBlob) zip.file(info.files.processed, page.processedBlob);
  }
  const blob = await zip.generateAsync({
    type: "blob",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
  const stamp = new Date().toISOString().slice(0, 10);
  downloadBlob(blob, `crispscan-backup-${stamp}.zip`);
}

async function readJson(zip, name) {
  const file = zip.file(name);
  if (!file) throw new Error(`Backup is missing ${name}.`);
  return JSON.parse(await file.async("string"));
}

export async function importBackup(file, mode) {
  if (!window.JSZip) throw new Error("JSZip failed to load.");
  const zip = await window.JSZip.loadAsync(file);
  const manifest = await readJson(zip, "manifest.json");
  if (manifest.app !== APP_NAME) {
    throw new Error("This archive was not created by CrispScan Studio.");
  }
  const folders = await readJson(zip, "folders.json");
  const documents = await readJson(zip, "documents.json");
  const pageMeta = await readJson(zip, "pages.json");
  const pages = [];
  for (const meta of pageMeta) {
    const rawFile = zip.file(meta.files.raw);
    const croppedFile = zip.file(meta.files.cropped);
    const processedFile = zip.file(meta.files.processed);
    if (!rawFile || !processedFile) continue;
    const rawBlob = await rawFile.async("blob");
    const processedBlob = await processedFile.async("blob");
    const croppedBlob = croppedFile ? await croppedFile.async("blob") : processedBlob;
    pages.push({
      ...meta,
      rawBlob: rawBlob.slice(0, rawBlob.size, "image/jpeg"),
      croppedBlob: croppedBlob.slice(0, croppedBlob.size, "image/jpeg"),
      processedBlob: processedBlob.slice(0, processedBlob.size, "image/jpeg"),
    });
  }
  const payload = { folders, documents, pages };
  if (mode === "overwrite") await replaceWorkspace(payload);
  else await mergeWorkspace(payload);
  return {
    documents: documents.length,
    pages: pages.length,
    mode,
  };
}
