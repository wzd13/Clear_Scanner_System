/**
 * CrispScan Studio — pixel filters on ImageData.
 * Intensity is 0–100. Photo, Document, and Color blend toward the original.
 * Clear and B&W use intensity as algorithm strength.
 */

export const FILTERS = [
  { id: "original", label: "Original", hint: "Unprocessed cropped image" },
  { id: "photo", label: "Photo", hint: "Subtle vibrancy and balanced gamma" },
  { id: "document", label: "Document", hint: "High-contrast grayscale, quieter paper" },
  { id: "clear", label: "Clear", hint: "Whiten paper, keep ink dark" },
  { id: "color", label: "Color", hint: "White balance and richer ink" },
  { id: "bw", label: "B&W", hint: "Crisp black-and-white text" },
];

function clamp(value) {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

function luma(r, g, b) {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function buildIntegral(gray, width, height) {
  const integral = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y += 1) {
    let row = 0;
    for (let x = 0; x < width; x += 1) {
      row += gray[y * width + x];
      integral[(y + 1) * (width + 1) + (x + 1)] = integral[y * (width + 1) + (x + 1)] + row;
    }
  }
  return integral;
}

function boxSum(integral, width, x0, y0, x1, y1) {
  const stride = width + 1;
  const a = integral[y0 * stride + x0];
  const b = integral[y0 * stride + (x1 + 1)];
  const c = integral[(y1 + 1) * stride + x0];
  const d = integral[(y1 + 1) * stride + (x1 + 1)];
  return d - b - c + a;
}

function otsuThreshold(hist, total) {
  let sum = 0;
  for (let i = 0; i < 256; i += 1) sum += i * hist[i];
  let sumB = 0;
  let weightB = 0;
  let max = 0;
  let threshold = 128;
  for (let t = 0; t < 256; t += 1) {
    weightB += hist[t];
    if (!weightB) continue;
    const weightF = total - weightB;
    if (!weightF) break;
    sumB += t * hist[t];
    const meanB = sumB / weightB;
    const meanF = (sum - sumB) / weightF;
    const between = weightB * weightF * (meanB - meanF) * (meanB - meanF);
    if (between > max) {
      max = between;
      threshold = t;
    }
  }
  return threshold;
}

function filterOriginal(source) {
  return new ImageData(new Uint8ClampedArray(source.data), source.width, source.height);
}

function filterPhoto(source, strength) {
  const { width, height, data } = source;
  const out = new Uint8ClampedArray(data);
  const gamma = 1 - 0.18 * strength;
  const sat = 0.28 * strength;
  for (let i = 0; i < out.length; i += 4) {
    let r = out[i];
    let g = out[i + 1];
    let b = out[i + 2];
    r = 255 * Math.pow(r / 255, gamma);
    g = 255 * Math.pow(g / 255, gamma);
    b = 255 * Math.pow(b / 255, gamma);
    const avg = (r + g + b) / 3;
    out[i] = clamp(r + (r - avg) * sat);
    out[i + 1] = clamp(g + (g - avg) * sat);
    out[i + 2] = clamp(b + (b - avg) * sat);
  }
  return new ImageData(out, width, height);
}

function filterDocument(source, strength) {
  const { width, height, data } = source;
  const gray = new Float32Array(width * height);
  for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
    gray[p] = luma(data[i], data[i + 1], data[i + 2]);
  }
  const contrast = 1.25 + 0.9 * strength;
  const out = new Uint8ClampedArray(data.length);
  for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
    const left = p % width > 0 ? gray[p - 1] : gray[p];
    const right = p % width < width - 1 ? gray[p + 1] : gray[p];
    const up = p - width >= 0 ? gray[p - width] : gray[p];
    const down = p + width < gray.length ? gray[p + width] : gray[p];
    const blur = (left + right + up + down) / 4;
    let value = gray[p] + strength * 0.65 * (gray[p] - blur);
    value = (value - 128) * contrast + 128;
    if (value > 168) {
      const lift = (value - 168) / 87;
      value = value + lift * 36 * strength;
    }
    if (value < 96) value *= 1 - 0.28 * strength;
    const v = clamp(value);
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
  return new ImageData(out, width, height);
}

function filterClear(source, strength) {
  const { width, height, data } = source;
  const gray = new Float32Array(width * height);
  for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
    gray[p] = luma(data[i], data[i + 1], data[i + 2]);
  }
  const radius = Math.max(8, Math.round(Math.min(width, height) / (48 - 18 * strength)));
  const integral = buildIntegral(gray, width, height);
  const cutoff = 0.78 + 0.14 * strength;
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius);
      const y0 = Math.max(0, y - radius);
      const x1 = Math.min(width - 1, x + radius);
      const y1 = Math.min(height - 1, y + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const mean = boxSum(integral, width, x0, y0, x1, y1) / area;
      const value = gray[y * width + x];
      const ratio = value / (mean + 8);
      let v;
      if (ratio >= cutoff) {
        const t = Math.min(1, (ratio - cutoff) / (1.05 - cutoff));
        v = 255 - (1 - t) * (1 - strength) * 28;
      } else {
        const t = ratio / cutoff;
        v = Math.pow(t, 1.35) * (210 - 90 * strength);
      }
      const byte = clamp(v);
      const i = (y * width + x) * 4;
      out[i] = byte;
      out[i + 1] = byte;
      out[i + 2] = byte;
      out[i + 3] = 255;
    }
  }
  return new ImageData(out, width, height);
}

function filterColor(source, strength) {
  const { width, height, data } = source;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  const count = data.length / 4;
  for (let i = 0; i < data.length; i += 4) {
    sumR += data[i];
    sumG += data[i + 1];
    sumB += data[i + 2];
  }
  const avgR = sumR / count || 1;
  const avgG = sumG / count || 1;
  const avgB = sumB / count || 1;
  const gray = (avgR + avgG + avgB) / 3;
  const gainR = 1 + (gray / avgR - 1) * strength;
  const gainG = 1 + (gray / avgG - 1) * strength;
  const gainB = 1 + (gray / avgB - 1) * strength;
  const sat = 0.45 * strength;
  const out = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i] * gainR;
    let g = data[i + 1] * gainG;
    let b = data[i + 2] * gainB;
    const avg = (r + g + b) / 3;
    r = r + (r - avg) * sat;
    g = g + (g - avg) * sat;
    b = b + (b - avg) * sat;
    const l = luma(r, g, b);
    if (l > 200) {
      const lift = ((l - 200) / 55) * 0.35 * strength;
      r += (255 - r) * lift;
      g += (255 - g) * lift;
      b += (255 - b) * lift;
    }
    out[i] = clamp(r);
    out[i + 1] = clamp(g);
    out[i + 2] = clamp(b);
    out[i + 3] = 255;
  }
  return new ImageData(out, width, height);
}

function filterBw(source, strength) {
  const { width, height, data } = source;
  const hist = new Uint32Array(256);
  const gray = new Uint8Array(width * height);
  for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
    const value = clamp(luma(data[i], data[i + 1], data[i + 2]));
    gray[p] = value;
    hist[value] += 1;
  }
  const base = otsuThreshold(hist, gray.length);
  const shift = Math.round((strength - 0.5) * 70);
  const threshold = clamp(base + shift);
  const out = new Uint8ClampedArray(data.length);
  for (let p = 0, i = 0; p < gray.length; p += 1, i += 4) {
    const v = gray[p] >= threshold ? 255 : 0;
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = 255;
  }
  return new ImageData(out, width, height);
}

function blend(original, filtered, amount) {
  if (amount >= 0.999) return filtered;
  const out = new Uint8ClampedArray(original.data);
  const src = filtered.data;
  for (let i = 0; i < out.length; i += 4) {
    out[i] = clamp(original.data[i] + (src[i] - original.data[i]) * amount);
    out[i + 1] = clamp(original.data[i + 1] + (src[i + 1] - original.data[i + 1]) * amount);
    out[i + 2] = clamp(original.data[i + 2] + (src[i + 2] - original.data[i + 2]) * amount);
    out[i + 3] = 255;
  }
  return new ImageData(out, original.width, original.height);
}

export function applyFilter(imageData, filterId, intensity = 100) {
  const amount = Math.max(0, Math.min(100, intensity)) / 100;
  if (filterId === "original" || amount === 0) return filterOriginal(imageData);
  let filtered;
  if (filterId === "photo") filtered = filterPhoto(imageData, amount);
  else if (filterId === "document") filtered = filterDocument(imageData, amount);
  else if (filterId === "clear") filtered = filterClear(imageData, 0.45 + amount * 0.55);
  else if (filterId === "color") filtered = filterColor(imageData, amount);
  else if (filterId === "bw") filtered = filterBw(imageData, amount);
  else filtered = filterOriginal(imageData);

  if (filterId === "clear" || filterId === "bw") return filtered;
  return blend(imageData, filtered, amount);
}

export function filterCanvas(sourceCanvas, filterId, intensity = 100) {
  const canvas = document.createElement("canvas");
  canvas.width = sourceCanvas.width;
  canvas.height = sourceCanvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (filterId === "original") {
    ctx.drawImage(sourceCanvas, 0, 0);
    return canvas;
  }
  ctx.drawImage(sourceCanvas, 0, 0);
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  ctx.putImageData(applyFilter(imageData, filterId, intensity), 0, 0);
  return canvas;
}

export function scaleCanvas(source, maxEdge) {
  const edge = Math.max(source.width, source.height);
  if (edge <= maxEdge) return source;
  const scale = maxEdge / edge;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
