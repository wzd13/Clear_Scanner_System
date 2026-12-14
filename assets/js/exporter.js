/**
 * CrispScan Studio — PDF, JPEG, share, and print export.
 */

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2500);
}

function canvasFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      canvas.getContext("2d").drawImage(image, 0, 0);
      URL.revokeObjectURL(url);
      resolve(canvas);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read a page image."));
    };
    image.src = url;
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not encode JPEG"))),
      type,
      quality
    );
  });
}

function fitInside(imgW, imgH, boxW, boxH) {
  const scale = Math.min(boxW / imgW, boxH / imgH);
  const w = imgW * scale;
  const h = imgH * scale;
  return {
    w,
    h,
    x: (boxW - w) / 2,
    y: (boxH - h) / 2,
  };
}

const PAPER_MM = {
  a4: { w: 210, h: 297 },
  letter: { w: 216, h: 279 },
};

export async function exportPdf({ pages, filename, paper, orientation, compress }) {
  if (!pages.length) throw new Error("Choose at least one page.");
  if (!window.jspdf?.jsPDF) {
    throw new Error("jsPDF failed to load. Check the network and reload.");
  }
  const quality = compress ? 0.72 : 0.92;
  const prepared = [];
  for (const page of pages) {
    const canvas = await canvasFromBlob(page.processedBlob);
    const blob = await canvasToBlob(canvas, "image/jpeg", quality);
    const dataUrl = await blobToDataUrl(blob);
    prepared.push({
      dataUrl,
      width: canvas.width,
      height: canvas.height,
    });
  }

  const { jsPDF } = window.jspdf;
  let doc = null;
  prepared.forEach((image, index) => {
    let pageW;
    let pageH;
    let margin = 8;
    if (paper === "fit") {
      const longEdge = 280;
      const ratio = image.width / image.height;
      if (ratio >= 1) {
        pageW = longEdge;
        pageH = longEdge / ratio;
      } else {
        pageH = longEdge;
        pageW = longEdge * ratio;
      }
      margin = 0;
    } else {
      const base = PAPER_MM[paper] || PAPER_MM.a4;
      const landscape = orientation === "landscape";
      pageW = landscape ? base.h : base.w;
      pageH = landscape ? base.w : base.h;
    }
    if (!doc) {
      doc = new jsPDF({
        unit: "mm",
        format: [pageW, pageH],
        orientation: pageW > pageH ? "landscape" : "portrait",
        compress: true,
      });
    } else {
      doc.addPage([pageW, pageH], pageW > pageH ? "landscape" : "portrait");
    }
    const boxW = pageW - margin * 2;
    const boxH = pageH - margin * 2;
    const fit = fitInside(image.width, image.height, boxW, boxH);
    doc.addImage(
      image.dataUrl,
      "JPEG",
      margin + fit.x,
      margin + fit.y,
      fit.w,
      fit.h,
      undefined,
      compress ? "MEDIUM" : "NONE"
    );
    if (index === 0 && !filename) filename = "crispscan.pdf";
  });
  doc.save(filename.endsWith(".pdf") ? filename : `${filename}.pdf`);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function exportJpeg({ pages, filename, quality }) {
  if (!pages.length) throw new Error("Choose at least one page.");
  const q = Math.max(0.1, Math.min(1, quality));
  const files = [];
  for (let i = 0; i < pages.length; i += 1) {
    const canvas = await canvasFromBlob(pages[i].processedBlob);
    const blob = await canvasToBlob(canvas, "image/jpeg", q);
    const stem = (filename || "crispscan").replace(/\.jpe?g$/i, "");
    const name = pages.length === 1 ? `${stem}.jpg` : `${stem}-${String(i + 1).padStart(2, "0")}.jpg`;
    files.push({ name, blob });
  }
  if (files.length === 1) {
    downloadBlob(files[0].blob, files[0].name);
    return;
  }
  if (!window.JSZip) throw new Error("JSZip failed to load.");
  const zip = new window.JSZip();
  files.forEach((file) => zip.file(file.name, file.blob));
  const zipped = await zip.generateAsync({ type: "blob" });
  const stem = (filename || "crispscan").replace(/\.zip$/i, "");
  downloadBlob(zipped, `${stem}.zip`);
}

export async function shareOrDownload(blob, filename, title) {
  const type = blob.type || "application/octet-stream";
  const file = new File([blob], filename, { type });
  const payload = { files: [file], title: title || filename };
  if (navigator.share && navigator.canShare && navigator.canShare(payload)) {
    await navigator.share(payload);
    return "shared";
  }
  downloadBlob(blob, filename);
  return "downloaded";
}

export function printPages(pages) {
  const root = document.getElementById("printRoot");
  const urls = [];
  root.innerHTML = "";
  pages.forEach((page) => {
    const img = document.createElement("img");
    const url = URL.createObjectURL(page.processedBlob);
    urls.push(url);
    img.src = url;
    img.alt = "Scanned page";
    root.appendChild(img);
  });
  const cleanup = () => {
    urls.forEach((url) => URL.revokeObjectURL(url));
    root.innerHTML = "";
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  window.setTimeout(() => window.print(), 250);
}

export { downloadBlob, canvasFromBlob, canvasToBlob };
