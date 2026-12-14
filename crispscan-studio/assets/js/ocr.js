/**
 * CrispScan Studio — Tesseract.js OCR helper.
 * Expects the global `Tesseract` build loaded from CDN.
 */

export const OCR_LANGUAGES = [
  { id: "eng", label: "English" },
  { id: "chi_sim", label: "Chinese Simplified" },
  { id: "spa", label: "Spanish" },
  { id: "fra", label: "French" },
  { id: "deu", label: "German" },
  { id: "por", label: "Portuguese" },
  { id: "ita", label: "Italian" },
  { id: "jpn", label: "Japanese" },
  { id: "kor", label: "Korean" },
  { id: "rus", label: "Russian" },
];

export async function recognizeImage(source, lang, onProgress) {
  if (!window.Tesseract) {
    throw new Error("Tesseract.js failed to load. Check the network and reload.");
  }
  const worker = await window.Tesseract.createWorker(lang, 1, {
    logger: (message) => {
      if (!onProgress) return;
      const progress = typeof message.progress === "number" ? message.progress : 0;
      onProgress({
        status: message.status || "working",
        progress,
      });
    },
  });
  try {
    const result = await worker.recognize(source);
    return (result.data.text || "").trim();
  } finally {
    await worker.terminate();
  }
}
