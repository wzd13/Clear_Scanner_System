/**
 * CrispScan Studio — document and page operations.
 */

import {
  uid,
  ROOT_FOLDER_ID,
  saveDocument,
  savePage,
  deletePage,
  deleteDocument,
  removeDocumentRecord,
  pagesForDocument,
  getDocument,
  reorderPages,
} from "./db.js";

export async function createDocument(folderId, title) {
  const now = Date.now();
  const doc = {
    id: uid(),
    folderId: folderId || ROOT_FOLDER_ID,
    title: title || "Untitled scan",
    createdAt: now,
    updatedAt: now,
  };
  await saveDocument(doc);
  return doc;
}

export async function touchDocument(documentId, patch = {}) {
  const doc = await getDocument(documentId);
  if (!doc) return null;
  const next = { ...doc, ...patch, updatedAt: Date.now() };
  await saveDocument(next);
  return next;
}

export async function insertPage(documentId, fields) {
  const existing = await pagesForDocument(documentId);
  const page = {
    id: uid(),
    documentId,
    sortIndex: existing.length,
    corners: null,
    filterName: "original",
    intensity: 100,
    ocrText: "",
    ocrLang: "eng",
    width: 0,
    height: 0,
    createdAt: Date.now(),
    ...fields,
  };
  await savePage(page);
  await touchDocument(documentId);
  return page;
}

export async function replacePage(pageId, fields) {
  const page = { ...fields, id: pageId };
  await savePage(page);
  await touchDocument(page.documentId);
  return page;
}

export async function removePage(documentId, pageId) {
  await deletePage(pageId);
  const pages = await pagesForDocument(documentId);
  await reorderPages(
    documentId,
    pages.map((page) => page.id)
  );
  await touchDocument(documentId);
  if (!pages.length) {
    await removeDocumentRecord(documentId);
    return { empty: true };
  }
  return { empty: false };
}

export async function movePage(documentId, pageId, direction) {
  const pages = await pagesForDocument(documentId);
  const index = pages.findIndex((page) => page.id === pageId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= pages.length) return;
  const ids = pages.map((page) => page.id);
  const [item] = ids.splice(index, 1);
  ids.splice(target, 0, item);
  await reorderPages(documentId, ids);
  await touchDocument(documentId);
}

export async function applyOrder(documentId, orderedIds) {
  await reorderPages(documentId, orderedIds);
  await touchDocument(documentId);
}

export async function extractPages(sourceId, pageIds, title, folderId) {
  const source = await getDocument(sourceId);
  const doc = await createDocument(folderId || source?.folderId || ROOT_FOLDER_ID, title);
  const moving = new Set(pageIds);
  const all = await pagesForDocument(sourceId);
  let index = 0;
  for (const page of all) {
    if (!moving.has(page.id)) continue;
    page.documentId = doc.id;
    page.sortIndex = index;
    index += 1;
    await savePage(page);
  }
  const remain = all.filter((page) => !moving.has(page.id));
  if (!remain.length) {
    await removeDocumentRecord(sourceId);
  } else {
    await reorderPages(
      sourceId,
      remain.map((page) => page.id)
    );
    await touchDocument(sourceId);
  }
  await touchDocument(doc.id);
  return doc;
}

export async function mergeDocuments(documentIds) {
  if (documentIds.length < 2) {
    throw new Error("Select at least two documents to merge.");
  }
  const targetId = documentIds[0];
  let sortIndex = (await pagesForDocument(targetId)).length;
  for (const id of documentIds.slice(1)) {
    const pages = await pagesForDocument(id);
    for (const page of pages) {
      page.documentId = targetId;
      page.sortIndex = sortIndex;
      sortIndex += 1;
      await savePage(page);
    }
    await removeDocumentRecord(id);
  }
  await touchDocument(targetId);
  return targetId;
}

export async function moveDocument(documentId, folderId) {
  return touchDocument(documentId, { folderId });
}

export { deleteDocument };
