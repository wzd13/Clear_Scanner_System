/**
 * CrispScan Studio — workspace controller.
 */

import {
  initDatabase,
  listFolders,
  listDocuments,
  listPages,
  saveFolder,
  deleteFolder,
  uid,
  ROOT_FOLDER_ID,
  getPage,
} from "./db.js";
import { PageCropper } from "./cropper.js";
import { FILTERS, filterCanvas } from "./filters.js";
import { OCR_LANGUAGES, recognizeImage } from "./ocr.js";
import {
  exportPdf,
  exportJpeg,
  printPages,
  shareOrDownload,
  canvasFromBlob,
  canvasToBlob,
} from "./exporter.js";
import { exportBackup, importBackup } from "./backup.js";
import {
  createDocument,
  insertPage,
  replacePage,
  removePage,
  movePage,
  applyOrder,
  extractPages,
  mergeDocuments,
  moveDocument,
  deleteDocument,
  touchDocument,
} from "./pages.js";

const PREVIEW_EDGE = 1000;
const SAVE_EDGE = 2200;

const state = {
  folders: [],
  documents: [],
  pages: [],
  folderId: ROOT_FOLDER_ID,
  docId: null,
  search: "",
  selectedDocs: new Set(),
  selectedPages: new Set(),
};

const editor = {
  cropper: null,
  queue: [],
  index: 0,
  docId: null,
  pageId: null,
  pageSnapshot: null,
  corners: null,
  filter: "document",
  intensity: 70,
  warpCache: null,
  cornersDirty: true,
  token: 0,
  timer: 0,
};

const urls = new Set();
let cameraStream = null;
let facingMode = "environment";
let torchOn = false;
let nameResolver = null;
let confirmResolver = null;

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function toast(message, tone = "primary") {
  const el = document.createElement("div");
  el.className = `toast align-items-center text-bg-${tone} border-0`;
  el.setAttribute("role", "status");
  el.innerHTML = `<div class="d-flex"><div class="toast-body">${escapeHtml(message)}</div><button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button></div>`;
  $("toastStack").appendChild(el);
  const instance = bootstrap.Toast.getOrCreateInstance(el, { delay: 3400 });
  instance.show();
  el.addEventListener("hidden.bs.toast", () => el.remove());
}

function trackUrl(blob) {
  const url = URL.createObjectURL(blob);
  urls.add(url);
  return url;
}

function releaseUrls() {
  urls.forEach((url) => URL.revokeObjectURL(url));
  urls.clear();
}

function formatWhen(ts) {
  return new Date(ts).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function pagesOf(documentId) {
  return state.pages
    .filter((page) => page.documentId === documentId)
    .sort((a, b) => a.sortIndex - b.sortIndex || a.createdAt - b.createdAt);
}

function visibleDocuments() {
  const query = state.search.trim().toLowerCase();
  return state.documents
    .filter((doc) => {
      if (!query && doc.folderId !== state.folderId) return false;
      if (!query) return true;
      if (doc.title.toLowerCase().includes(query)) return true;
      return state.pages.some(
        (page) =>
          page.documentId === doc.id && (page.ocrText || "").toLowerCase().includes(query)
      );
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

async function reload() {
  state.folders = await listFolders();
  state.documents = await listDocuments();
  state.pages = await listPages();
  if (state.docId && !state.documents.some((doc) => doc.id === state.docId)) {
    state.docId = null;
  }
  render();
}

function render() {
  releaseUrls();
  renderFolders();
  renderDocuments();
  renderWorkspace();
}

function renderFolders() {
  const list = $("folderList");
  const counts = new Map();
  state.documents.forEach((doc) => {
    counts.set(doc.folderId, (counts.get(doc.folderId) || 0) + 1);
  });
  const folders = [...state.folders].sort((a, b) => {
    if (a.id === ROOT_FOLDER_ID) return -1;
    if (b.id === ROOT_FOLDER_ID) return 1;
    return a.name.localeCompare(b.name);
  });
  list.innerHTML = folders
    .map((folder) => {
      const active = folder.id === state.folderId ? " active" : "";
      const locked = folder.id === ROOT_FOLDER_ID;
      return `<div class="cs-folder${active}" data-folder="${folder.id}">
        <button type="button" class="cs-folder-open" data-action="open">
          <i class="fa-solid ${locked ? "fa-house" : "fa-folder"}"></i>
          <span>${escapeHtml(folder.name)}</span>
          <em>${counts.get(folder.id) || 0}</em>
        </button>
        <span class="cs-folder-tools">
          <button type="button" data-action="rename" title="Rename folder"><i class="fa-solid fa-pen"></i></button>
          ${locked ? "" : '<button type="button" data-action="delete" title="Delete folder"><i class="fa-solid fa-trash"></i></button>'}
        </span>
      </div>`;
    })
    .join("");

  const move = $("moveFolder");
  const current = state.documents.find((doc) => doc.id === state.docId);
  move.innerHTML = folders
    .map(
      (folder) =>
        `<option value="${folder.id}" ${current && current.folderId === folder.id ? "selected" : ""}>${escapeHtml(folder.name)}</option>`
    )
    .join("");
}

function renderDocuments() {
  const grid = $("docGrid");
  const docs = visibleDocuments();
  $("libraryTitle").textContent = state.search.trim()
    ? "Search results"
    : state.folders.find((folder) => folder.id === state.folderId)?.name || "Root";
  $("mergeDocsBtn").disabled = state.selectedDocs.size < 2;
  if (!docs.length) {
    grid.innerHTML = `<div class="cs-empty"><i class="fa-regular fa-file-lines"></i><p>${
      state.search.trim() ? "No documents match that search." : "This folder is empty. Import a photo, PDF, or open the camera."
    }</p></div>`;
    return;
  }
  grid.innerHTML = docs
    .map((doc) => {
      const pages = pagesOf(doc.id);
      const thumb = pages[0]?.processedBlob
        ? `<img src="${trackUrl(pages[0].processedBlob)}" alt="">`
        : `<span class="cs-missing">No page</span>`;
      const checked = state.selectedDocs.has(doc.id) ? "checked" : "";
      return `<article class="cs-doc ${state.docId === doc.id ? "is-open" : ""}" data-doc="${doc.id}">
        <label class="cs-check"><input type="checkbox" data-select="doc" ${checked} aria-label="Select document"></label>
        <div class="cs-thumb">${thumb}</div>
        <div class="cs-doc-meta">
          <strong>${escapeHtml(doc.title)}</strong>
          <small>${pages.length} page${pages.length === 1 ? "" : "s"} · ${formatWhen(doc.updatedAt)}</small>
        </div>
      </article>`;
    })
    .join("");
}

function renderWorkspace() {
  const panel = $("docWorkspace");
  const doc = state.documents.find((item) => item.id === state.docId);
  if (!doc) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  $("docTitle").value = doc.title;
  const pages = pagesOf(doc.id);
  $("pageCountLabel").textContent = `${pages.length} page${pages.length === 1 ? "" : "s"}`;
  $("selectAllPages").checked = pages.length > 0 && pages.every((page) => state.selectedPages.has(page.id));
  $("extractBtn").disabled = state.selectedPages.size === 0;
  $("exportBtn").disabled = pages.length === 0;
  $("printBtn").disabled = pages.length === 0;
  const grid = $("pageGrid");
  grid.innerHTML = pages
    .map((page, index) => {
      const checked = state.selectedPages.has(page.id) ? "checked" : "";
      const ocr = page.ocrText ? "Has OCR text" : "No OCR text yet";
      return `<article class="cs-page" draggable="true" data-page="${page.id}">
        <header>
          <label class="cs-check"><input type="checkbox" data-select="page" ${checked} aria-label="Select page ${index + 1}"></label>
          <span>Page ${index + 1}</span>
          <span class="cs-ocr-flag ${page.ocrText ? "is-on" : ""}" title="${ocr}"><i class="fa-solid fa-font"></i></span>
        </header>
        <img src="${trackUrl(page.processedBlob)}" alt="Page ${index + 1}">
        <footer>
          <button type="button" data-action="up" title="Move up"><i class="fa-solid fa-arrow-up"></i></button>
          <button type="button" data-action="down" title="Move down"><i class="fa-solid fa-arrow-down"></i></button>
          <button type="button" data-action="edit" title="Re-crop"><i class="fa-solid fa-crop-simple"></i></button>
          <button type="button" data-action="ocr" title="OCR"><i class="fa-solid fa-eye"></i></button>
          <button type="button" data-action="share" title="Share"><i class="fa-solid fa-share-nodes"></i></button>
          <button type="button" data-action="delete" title="Delete page"><i class="fa-solid fa-trash"></i></button>
        </footer>
      </article>`;
    })
    .join("");
}

function askText(title, value) {
  $("nameModalTitle").textContent = title;
  $("nameInput").value = value || "";
  const modal = bootstrap.Modal.getOrCreateInstance($("nameModal"));
  modal.show();
  setTimeout(() => $("nameInput").focus(), 220);
  return new Promise((resolve) => {
    nameResolver = resolve;
  });
}

function askConfirm(message) {
  $("confirmMessage").textContent = message;
  const modal = bootstrap.Modal.getOrCreateInstance($("confirmModal"));
  modal.show();
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function finishName(value) {
  const resolve = nameResolver;
  nameResolver = null;
  bootstrap.Modal.getInstance($("nameModal"))?.hide();
  if (resolve) resolve(value);
}

function finishConfirm(value) {
  const resolve = confirmResolver;
  confirmResolver = null;
  bootstrap.Modal.getInstance($("confirmModal"))?.hide();
  if (resolve) resolve(value);
}

async function onFolderClick(event) {
  const row = event.target.closest("[data-folder]");
  if (!row) return;
  const button = event.target.closest("[data-action]");
  const id = row.dataset.folder;
  const action = button?.dataset.action || "open";
  if (action === "open") {
    state.folderId = id;
    state.search = "";
    $("searchInput").value = "";
    $("sidebar").classList.remove("is-open");
    render();
    return;
  }
  const folder = state.folders.find((item) => item.id === id);
  if (action === "rename") {
    const name = await askText("Rename folder", folder.name);
    if (!name) return;
    await saveFolder({ ...folder, name });
    await reload();
    return;
  }
  if (action === "delete") {
    const ok = await askConfirm("Delete this folder? Its documents move to Root.");
    if (!ok) return;
    await deleteFolder(id);
    if (state.folderId === id) state.folderId = ROOT_FOLDER_ID;
    await reload();
    toast("Folder deleted. Documents are in Root.");
  }
}

async function onDocClick(event) {
  const card = event.target.closest("[data-doc]");
  if (!card) return;
  if (event.target.closest("[data-select]")) {
    const id = card.dataset.doc;
    if (event.target.checked) state.selectedDocs.add(id);
    else state.selectedDocs.delete(id);
    $("mergeDocsBtn").disabled = state.selectedDocs.size < 2;
    return;
  }
  state.docId = card.dataset.doc;
  state.selectedPages = new Set();
  render();
  $("docWorkspace").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function onPageClick(event) {
  const card = event.target.closest("[data-page]");
  if (!card) return;
  const pageId = card.dataset.page;
  if (event.target.closest("[data-select]")) {
    if (event.target.checked) state.selectedPages.add(pageId);
    else state.selectedPages.delete(pageId);
    $("extractBtn").disabled = state.selectedPages.size === 0;
    return;
  }
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (!action) return;
  const page = state.pages.find((item) => item.id === pageId);
  if (!page) return;
  if (action === "up") await movePage(state.docId, pageId, -1);
  if (action === "down") await movePage(state.docId, pageId, 1);
  if (action === "delete") {
    const ok = await askConfirm("Delete this page?");
    if (!ok) return;
    const result = await removePage(state.docId, pageId);
    state.selectedPages.delete(pageId);
    if (result.empty) state.docId = null;
    toast("Page deleted.");
  }
  if (action === "edit") {
    await editPage(page);
    return;
  }
  if (action === "ocr") {
    openOcr(page);
    return;
  }
  if (action === "share") {
    const doc = state.documents.find((item) => item.id === page.documentId);
    try {
      const mode = await shareOrDownload(page.processedBlob, `${doc?.title || "page"}.jpg`, doc?.title);
      toast(mode === "shared" ? "Share sheet opened." : "JPEG downloaded.");
    } catch (error) {
      if (error?.name !== "AbortError") toast(error.message || "Share failed.", "danger");
    }
    return;
  }
  if (action === "up" || action === "down" || action === "delete") await reload();
}

let dragPageId = null;

function onPageDragStart(event) {
  const card = event.target.closest("[data-page]");
  if (!card) return;
  dragPageId = card.dataset.page;
  event.dataTransfer.effectAllowed = "move";
}

function onPageDragOver(event) {
  if (!dragPageId) return;
  const card = event.target.closest("[data-page]");
  if (!card) return;
  event.preventDefault();
}

async function onPageDrop(event) {
  const card = event.target.closest("[data-page]");
  if (!card || !dragPageId) return;
  event.preventDefault();
  const ids = pagesOf(state.docId).map((page) => page.id);
  const from = ids.indexOf(dragPageId);
  const to = ids.indexOf(card.dataset.page);
  dragPageId = null;
  if (from < 0 || to < 0 || from === to) return;
  const [item] = ids.splice(from, 1);
  ids.splice(to, 0, item);
  await applyOrder(state.docId, ids);
  await reload();
}

function selectedOrAllPages() {
  const pages = pagesOf(state.docId);
  const picked = pages.filter((page) => state.selectedPages.has(page.id));
  return picked.length ? picked : pages;
}

async function blobFromCanvas(canvas, quality = 0.92) {
  return canvasToBlob(canvas, "image/jpeg", quality);
}

function imageFileToCanvas(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const maxEdge = 2800;
      const scale = Math.min(1, maxEdge / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not read ${file.name}`));
    };
    image.src = url;
  });
}

async function pdfFileToCanvases(file) {
  if (!window.pdfjsLib) throw new Error("PDF.js failed to load.");
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await window.pdfjsLib.getDocument({ data }).promise;
  const canvases = [];
  for (let number = 1; number <= pdf.numPages; number += 1) {
    const page = await pdf.getPage(number);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement("canvas");
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
    canvases.push(canvas);
  }
  return canvases;
}

async function filesToCanvases(fileList) {
  const files = [...fileList];
  const canvases = [];
  for (const file of files) {
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    if (isPdf) canvases.push(...(await pdfFileToCanvases(file)));
    else canvases.push(await imageFileToCanvas(file));
  }
  return canvases;
}

function setEditorStatus(text) {
  $("editorStatus").textContent = text;
}

function renderFilterButtons() {
  $("filterBar").innerHTML = FILTERS.map(
    (filter) =>
      `<button type="button" class="cs-filter ${filter.id === editor.filter ? "active" : ""}" data-filter="${filter.id}" title="${escapeHtml(filter.hint)}">${filter.label}</button>`
  ).join("");
  $("intensityRange").disabled = editor.filter === "original";
  $("intensityRange").value = String(editor.intensity);
  $("intensityValue").textContent = editor.filter === "original" ? "—" : `${editor.intensity}%`;
}

function schedulePreview() {
  window.clearTimeout(editor.timer);
  editor.timer = window.setTimeout(() => {
    buildPreview().catch((error) => {
      setEditorStatus(error.message || "Preview failed.");
    });
  }, 180);
}

async function buildPreview() {
  if (!editor.cropper?.raster) return;
  editor.token += 1;
  const token = editor.token;
  setEditorStatus("Preparing preview…");
  if (!editor.warpCache || editor.cornersDirty) {
    editor.warpCache = await editor.cropper.warp(PREVIEW_EDGE, (progress) => {
      if (token === editor.token) setEditorStatus(`Warping ${Math.round(progress * 100)}%`);
    });
    editor.cornersDirty = false;
  }
  if (token !== editor.token) return;
  const filtered = filterCanvas(editor.warpCache, editor.filter, editor.intensity);
  $("previewImage").src = filtered.toDataURL("image/jpeg", 0.86);
  setEditorStatus("Preview ready. Save to store the full-resolution page.");
}

function showEditorQueue() {
  const many = editor.queue.length > 1 && !editor.pageId;
  $("saveNextBtn").hidden = !many || editor.index >= editor.queue.length - 1;
  $("queueLabel").textContent = many
    ? `Image ${editor.index + 1} of ${editor.queue.length}`
    : editor.pageId
      ? "Re-editing original capture"
      : "New page";
  $("editorTitle").value = $("editorTitle").value || "Untitled scan";
}

async function mountEditorImage() {
  const source = editor.queue[editor.index];
  if (!editor.cropper) {
    editor.cropper = new PageCropper($("cropCanvas"), $("loupeCanvas"));
    editor.cropper.onChange = () => {
      editor.cornersDirty = true;
      editor.warpCache = null;
      schedulePreview();
    };
  }
  const corners = editor.index === 0 ? editor.corners : null;
  editor.cropper.load(source, corners);
  editor.corners = null;
  editor.cornersDirty = true;
  editor.warpCache = null;
  renderFilterButtons();
  showEditorQueue();
  editor.cropper.resize();
  schedulePreview();
}

async function openEditor(canvases, options) {
  editor.queue = canvases;
  editor.index = 0;
  editor.docId = options.docId || null;
  editor.pageId = options.pageId || null;
  editor.pageSnapshot = options.pageSnapshot || null;
  editor.corners = options.corners || null;
  editor.filter = options.filter || "document";
  editor.intensity = options.intensity ?? 70;
  $("editorTitle").value = options.title || "Untitled scan";
  const modal = bootstrap.Modal.getOrCreateInstance($("editorModal"));
  modal.show();
  await new Promise((resolve) => {
    if ($("editorModal").classList.contains("show")) resolve();
    else $("editorModal").addEventListener("shown.bs.modal", () => resolve(), { once: true });
  });
  await mountEditorImage();
}

async function editPage(page) {
  const fresh = await getPage(page.id);
  const canvas = await canvasFromBlob(fresh.rawBlob);
  await openEditor([canvas], {
    docId: fresh.documentId,
    pageId: fresh.id,
    pageSnapshot: fresh,
    corners: fresh.corners,
    filter: fresh.filterName || "document",
    intensity: fresh.intensity ?? 70,
    title: state.documents.find((doc) => doc.id === fresh.documentId)?.title || "Scan",
  });
}

async function saveCurrentPage(advance) {
  const title = $("editorTitle").value.trim() || "Untitled scan";
  setEditorStatus("Saving full-resolution page…");
  $("savePageBtn").disabled = true;
  $("saveNextBtn").disabled = true;
  try {
    const rawCanvas = editor.cropper.exportRaw();
    const warped = await editor.cropper.warp(SAVE_EDGE, (progress) => {
      setEditorStatus(`Flattening page ${Math.round(progress * 100)}%`);
    });
    const processed = filterCanvas(warped, editor.filter, editor.intensity);
    const payload = {
      rawBlob: await blobFromCanvas(rawCanvas, 0.92),
      croppedBlob: await blobFromCanvas(warped, 0.92),
      processedBlob: await blobFromCanvas(processed, 0.92),
      corners: editor.cropper.getCorners(),
      filterName: editor.filter,
      intensity: editor.intensity,
      width: processed.width,
      height: processed.height,
    };
    let docId = editor.docId;
    if (editor.pageId && editor.pageSnapshot) {
      await replacePage(editor.pageId, {
        ...editor.pageSnapshot,
        ...payload,
        documentId: editor.pageSnapshot.documentId,
        sortIndex: editor.pageSnapshot.sortIndex,
        ocrText: editor.pageSnapshot.ocrText || "",
        ocrLang: editor.pageSnapshot.ocrLang || "eng",
        createdAt: editor.pageSnapshot.createdAt,
      });
      docId = editor.pageSnapshot.documentId;
      if (title) await touchDocument(docId, { title });
    } else {
      if (!docId) {
        const folderId = state.folderId || ROOT_FOLDER_ID;
        const doc = await createDocument(folderId, title);
        docId = doc.id;
        editor.docId = docId;
      } else if (editor.index === 0) {
        await touchDocument(docId, { title });
      }
      await insertPage(docId, payload);
    }
    state.docId = docId;
    toast("Page saved.");
    if (advance && editor.index < editor.queue.length - 1) {
      editor.index += 1;
      editor.pageId = null;
      editor.pageSnapshot = null;
      await mountEditorImage();
    } else {
      bootstrap.Modal.getInstance($("editorModal"))?.hide();
    }
    await reload();
  } catch (error) {
    toast(error.message || "Could not save the page.", "danger");
    setEditorStatus(error.message || "Save failed.");
  } finally {
    $("savePageBtn").disabled = false;
    $("saveNextBtn").disabled = false;
  }
}

async function handleFiles(fileList, docId) {
  if (!fileList?.length) return;
  try {
    toast("Reading files…");
    const canvases = await filesToCanvases(fileList);
    if (!canvases.length) return;
    const doc = state.documents.find((item) => item.id === (docId || state.docId));
    const firstName = fileList[0].name.replace(/\.[^.]+$/, "");
    await openEditor(canvases, {
      docId: docId || null,
      title: doc?.title || firstName || "Untitled scan",
      filter: "document",
      intensity: 70,
    });
  } catch (error) {
    toast(error.message || "Import failed.", "danger");
  }
}

function stopCamera() {
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }
  torchOn = false;
  $("cameraVideo").srcObject = null;
}

async function startCamera() {
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("This browser does not expose a camera API.");
  }
  const [width, height] = $("camResolution").value.split("x").map(Number);
  cameraStream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode,
      width: { ideal: width },
      height: { ideal: height },
    },
  });
  const video = $("cameraVideo");
  video.srcObject = cameraStream;
  await video.play();
  const track = cameraStream.getVideoTracks()[0];
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  $("torchBtn").disabled = !caps.torch;
  $("torchBtn").classList.toggle("active", false);
}

async function openCamera() {
  const modal = bootstrap.Modal.getOrCreateInstance($("cameraModal"));
  modal.show();
  try {
    await startCamera();
  } catch (error) {
    toast(error.message || "Camera permission was blocked.", "danger");
  }
}

async function captureFrame() {
  const video = $("cameraVideo");
  if (!video.videoWidth) return;
  $("shutter").classList.add("is-flash");
  window.setTimeout(() => $("shutter").classList.remove("is-flash"), 180);
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext("2d").drawImage(video, 0, 0);
  bootstrap.Modal.getInstance($("cameraModal"))?.hide();
  const stamp = new Date().toLocaleString();
  await openEditor([canvas], {
    docId: state.docId,
    title: state.docId
      ? state.documents.find((doc) => doc.id === state.docId)?.title
      : `Scan ${stamp}`,
    filter: "document",
    intensity: 72,
  });
}

let ocrPage = null;

function openOcr(page) {
  ocrPage = page;
  $("ocrLang").value = page.ocrLang || "eng";
  $("ocrText").value = page.ocrText || "";
  $("ocrProgress").style.width = "0%";
  $("ocrStatus").textContent = "Ready";
  bootstrap.Modal.getOrCreateInstance($("ocrModal")).show();
}

async function runOcr() {
  if (!ocrPage) return;
  $("ocrRunBtn").disabled = true;
  try {
    const canvas = await canvasFromBlob(ocrPage.processedBlob);
    const text = await recognizeImage(canvas, $("ocrLang").value, ({ status, progress }) => {
      $("ocrStatus").textContent = status;
      $("ocrProgress").style.width = `${Math.round(progress * 100)}%`;
    });
    $("ocrText").value = text;
    $("ocrProgress").style.width = "100%";
    $("ocrStatus").textContent = "Done";
  } catch (error) {
    toast(error.message || "OCR failed.", "danger");
    $("ocrStatus").textContent = "Failed";
  } finally {
    $("ocrRunBtn").disabled = false;
  }
}

async function saveOcr() {
  if (!ocrPage) return;
  const fresh = await getPage(ocrPage.id);
  fresh.ocrText = $("ocrText").value;
  fresh.ocrLang = $("ocrLang").value;
  await replacePage(fresh.id, fresh);
  toast("OCR text saved on this page.");
  bootstrap.Modal.getInstance($("ocrModal"))?.hide();
  await reload();
}

function openExport() {
  const doc = state.documents.find((item) => item.id === state.docId);
  if (!doc) return;
  $("exportName").value = doc.title;
  $("exportScope").textContent = state.selectedPages.size
    ? `${state.selectedPages.size} selected page(s)`
    : "All pages in this document";
  bootstrap.Modal.getOrCreateInstance($("exportModal")).show();
}

async function runExport() {
  const pages = selectedOrAllPages();
  const name = $("exportName").value.trim() || "crispscan";
  const kind = $("exportKind").value;
  $("doExportBtn").disabled = true;
  try {
    if (kind === "pdf") {
      await exportPdf({
        pages,
        filename: name,
        paper: $("paperSize").value,
        orientation: $("orientation").value,
        compress: $("compressChk").checked,
      });
    } else {
      await exportJpeg({
        pages,
        filename: name,
        quality: Number($("jpegQuality").value) / 100,
      });
    }
    toast("Export finished.");
    bootstrap.Modal.getInstance($("exportModal"))?.hide();
  } catch (error) {
    toast(error.message || "Export failed.", "danger");
  } finally {
    $("doExportBtn").disabled = false;
  }
}

function syncExportFields() {
  const pdf = $("exportKind").value === "pdf";
  $("pdfOptions").hidden = !pdf;
  $("jpgOptions").hidden = pdf;
}

function applyTheme(theme) {
  document.documentElement.setAttribute("data-bs-theme", theme);
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("crispscan-theme", theme);
  $("themeIcon").className = theme === "dark" ? "fa-solid fa-sun" : "fa-solid fa-moon";
}

function wire() {
  $("folderList").addEventListener("click", (event) => {
    onFolderClick(event).catch((error) => toast(error.message, "danger"));
  });
  $("docGrid").addEventListener("click", (event) => {
    onDocClick(event).catch((error) => toast(error.message, "danger"));
  });
  $("pageGrid").addEventListener("click", (event) => {
    onPageClick(event).catch((error) => toast(error.message, "danger"));
  });
  $("pageGrid").addEventListener("dragstart", onPageDragStart);
  $("pageGrid").addEventListener("dragover", onPageDragOver);
  $("pageGrid").addEventListener("drop", (event) => {
    onPageDrop(event).catch((error) => toast(error.message, "danger"));
  });

  $("searchInput").addEventListener("input", () => {
    state.search = $("searchInput").value;
    render();
  });
  $("menuBtn").addEventListener("click", () => $("sidebar").classList.toggle("is-open"));
  $("themeBtn").addEventListener("click", () => {
    const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
    applyTheme(next);
  });
  $("newFolderBtn").addEventListener("click", async () => {
    const name = await askText("New folder", "");
    if (!name) return;
    await saveFolder({ id: uid(), name, createdAt: Date.now() });
    await reload();
  });
  $("importBtn").addEventListener("click", () => $("fileInput").click());
  $("addPagesBtn").addEventListener("click", () => {
    if (!state.docId) return;
    $("addInput").click();
  });
  $("fileInput").addEventListener("change", () => {
    const files = $("fileInput").files;
    handleFiles(files, null).finally(() => {
      $("fileInput").value = "";
    });
  });
  $("addInput").addEventListener("change", () => {
    const files = $("addInput").files;
    handleFiles(files, state.docId).finally(() => {
      $("addInput").value = "";
    });
  });
  $("cameraBtn").addEventListener("click", () => openCamera());
  $("camResolution").addEventListener("change", () => {
    startCamera().catch((error) => toast(error.message, "danger"));
  });
  $("switchCamBtn").addEventListener("click", () => {
    facingMode = facingMode === "environment" ? "user" : "environment";
    startCamera().catch((error) => toast(error.message, "danger"));
  });
  $("torchBtn").addEventListener("click", async () => {
    const track = cameraStream?.getVideoTracks()[0];
    if (!track) return;
    torchOn = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      $("torchBtn").classList.toggle("active", torchOn);
    } catch (error) {
      torchOn = false;
      toast("Torch is not available on this camera.", "warning");
    }
  });
  $("captureBtn").addEventListener("click", () => {
    captureFrame().catch((error) => toast(error.message, "danger"));
  });
  $("cameraModal").addEventListener("hidden.bs.modal", stopCamera);

  $("filterBar").addEventListener("click", (event) => {
    const button = event.target.closest("[data-filter]");
    if (!button) return;
    editor.filter = button.dataset.filter;
    if (editor.filter === "clear") editor.intensity = 75;
    if (editor.filter === "bw") editor.intensity = 50;
    if (editor.filter === "photo") editor.intensity = 60;
    renderFilterButtons();
    schedulePreview();
  });
  $("intensityRange").addEventListener("input", () => {
    editor.intensity = Number($("intensityRange").value);
    $("intensityValue").textContent = `${editor.intensity}%`;
    schedulePreview();
  });
  $("detectBtn").addEventListener("click", () => {
    editor.cropper?.autoDetect();
    editor.cornersDirty = true;
    editor.warpCache = null;
    schedulePreview();
  });
  $("resetBtn").addEventListener("click", () => {
    editor.cropper?.resetCorners();
    editor.cornersDirty = true;
    editor.warpCache = null;
    schedulePreview();
  });
  $("rotLeftBtn").addEventListener("click", () => {
    editor.cropper?.rotate(-1);
    editor.cornersDirty = true;
    editor.warpCache = null;
    schedulePreview();
  });
  $("rotRightBtn").addEventListener("click", () => {
    editor.cropper?.rotate(1);
    editor.cornersDirty = true;
    editor.warpCache = null;
    schedulePreview();
  });
  $("savePageBtn").addEventListener("click", () => saveCurrentPage(false));
  $("saveNextBtn").addEventListener("click", () => saveCurrentPage(true));
  window.addEventListener("resize", () => editor.cropper?.resize());

  $("docTitle").addEventListener("change", async () => {
    const title = $("docTitle").value.trim();
    if (!state.docId || !title) return;
    await touchDocument(state.docId, { title });
    await reload();
  });
  $("moveFolder").addEventListener("change", async () => {
    if (!state.docId) return;
    await moveDocument(state.docId, $("moveFolder").value);
    state.folderId = $("moveFolder").value;
    await reload();
    toast("Document moved.");
  });
  $("deleteDocBtn").addEventListener("click", async () => {
    if (!state.docId) return;
    const ok = await askConfirm("Delete this document and all of its pages?");
    if (!ok) return;
    await deleteDocument(state.docId);
    state.docId = null;
    await reload();
  });
  $("extractBtn").addEventListener("click", async () => {
    const title = await askText("New document title", "Extracted pages");
    if (!title) return;
    const doc = await extractPages(state.docId, [...state.selectedPages], title);
    state.selectedPages = new Set();
    state.docId = doc.id;
    await reload();
    toast("Pages moved into a new document.");
  });
  $("mergeDocsBtn").addEventListener("click", async () => {
    const ids = [...state.selectedDocs];
    const ok = await askConfirm("Merge the selected documents into the first one you checked?");
    if (!ok) return;
    const target = await mergeDocuments(ids);
    state.selectedDocs = new Set();
    state.docId = target;
    await reload();
    toast("Documents merged.");
  });
  $("selectAllPages").addEventListener("change", () => {
    state.selectedPages = new Set();
    if ($("selectAllPages").checked) {
      pagesOf(state.docId).forEach((page) => state.selectedPages.add(page.id));
    }
    renderWorkspace();
  });

  $("ocrRunBtn").addEventListener("click", () => runOcr());
  $("ocrCopyBtn").addEventListener("click", async () => {
    await navigator.clipboard.writeText($("ocrText").value);
    toast("Copied to clipboard.");
  });
  $("ocrSaveBtn").addEventListener("click", () => {
    saveOcr().catch((error) => toast(error.message, "danger"));
  });
  $("exportBtn").addEventListener("click", openExport);
  $("exportKind").addEventListener("change", syncExportFields);
  $("jpegQuality").addEventListener("input", () => {
    $("jpegQualityValue").textContent = `${$("jpegQuality").value}%`;
  });
  $("doExportBtn").addEventListener("click", () => runExport());
  $("printBtn").addEventListener("click", () => printPages(selectedOrAllPages()));

  $("backupExportBtn").addEventListener("click", () => {
    exportBackup()
      .then(() => toast("Backup downloaded."))
      .catch((error) => toast(error.message, "danger"));
  });
  $("doRestoreBtn").addEventListener("click", async () => {
    const file = $("backupFile").files[0];
    if (!file) {
      toast("Choose a CrispScan backup zip first.", "warning");
      return;
    }
    const mode = $("restoreMode").value;
    if (mode === "overwrite") {
      const ok = await askConfirm("Overwrite replaces the entire workspace with this backup.");
      if (!ok) return;
    }
    try {
      const result = await importBackup(file, mode);
      state.docId = null;
      state.selectedDocs = new Set();
      state.selectedPages = new Set();
      await reload();
      toast(`Restored ${result.documents} documents (${result.mode}).`);
      bootstrap.Modal.getInstance($("backupModal"))?.hide();
    } catch (error) {
      toast(error.message || "Restore failed.", "danger");
    }
  });

  $("nameOkBtn").addEventListener("click", () => finishName($("nameInput").value.trim()));
  $("nameModal").addEventListener("hidden.bs.modal", () => {
    if (nameResolver) finishName(null);
  });
  $("nameInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") finishName($("nameInput").value.trim());
  });
  $("confirmOkBtn").addEventListener("click", () => finishConfirm(true));
  $("confirmModal").addEventListener("hidden.bs.modal", () => {
    if (confirmResolver) finishConfirm(false);
  });

  let dragDepth = 0;
  const carriesFiles = (event) => [...(event.dataTransfer?.types || [])].includes("Files");
  window.addEventListener("dragenter", (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    $("dropMask").hidden = false;
  });
  window.addEventListener("dragover", (event) => {
    if (carriesFiles(event)) event.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    if (dragDepth === 0) return;
    dragDepth -= 1;
    if (dragDepth <= 0) {
      dragDepth = 0;
      $("dropMask").hidden = true;
    }
  });
  window.addEventListener("drop", (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    $("dropMask").hidden = true;
    if (event.dataTransfer?.files?.length) {
      handleFiles(event.dataTransfer.files, null);
    }
  });

  OCR_LANGUAGES.forEach((lang) => {
    const option = document.createElement("option");
    option.value = lang.id;
    option.textContent = lang.label;
    $("ocrLang").appendChild(option);
  });
  applyTheme(localStorage.getItem("crispscan-theme") || "light");
  syncExportFields();
}

async function main() {
  if (window.pdfjsLib) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
  }
  wire();
  try {
    await initDatabase();
    await reload();
  } catch (error) {
    toast(error.message || "Could not open the local database.", "danger");
  } finally {
    $("boot").hidden = true;
  }
}

main();
