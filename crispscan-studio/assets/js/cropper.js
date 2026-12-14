/**
 * CrispScan Studio — four-corner cropper, loupe, and projective warp.
 * Corners live in source-image pixels. The view canvas letterboxes the photo.
 */

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function solveLinear(matrix, vector) {
  const n = vector.length;
  const m = matrix.map((row, index) => [...row, vector[index]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    }
    if (Math.abs(m[pivot][col]) < 1e-10) return null;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    for (let row = col + 1; row < n; row += 1) {
      const factor = m[row][col] / m[col][col];
      for (let k = col; k <= n; k += 1) m[row][k] -= factor * m[col][k];
    }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i -= 1) {
    let sum = m[i][n];
    for (let k = i + 1; k < n; k += 1) sum -= m[i][k] * x[k];
    x[i] = sum / m[i][i];
  }
  return x;
}

/** Homography mapping `from` points onto `to` points. h22 is fixed at 1. */
export function homography(from, to) {
  const a = [];
  const b = [];
  for (let i = 0; i < 4; i += 1) {
    const x = from[i].x;
    const y = from[i].y;
    const u = to[i].x;
    const v = to[i].y;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinear(a, b);
  if (!h) return null;
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

function applyH(h, x, y) {
  const w = h[6] * x + h[7] * y + h[8];
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w];
}

export function orderCorners(points) {
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  return [...points].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );
}

function quadArea(pts) {
  let sum = 0;
  for (let i = 0; i < 4; i += 1) {
    const next = pts[(i + 1) % 4];
    sum += pts[i].x * next.y - next.x * pts[i].y;
  }
  return Math.abs(sum) / 2;
}

function sampleBilinear(data, width, height, x, y) {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return [255, 255, 255, 255];
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const dx = x - x0;
  const dy = y - y0;
  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;
  const out = [0, 0, 0, 255];
  for (let c = 0; c < 3; c += 1) {
    const top = data[i00 + c] * (1 - dx) + data[i10 + c] * dx;
    const bottom = data[i01 + c] * (1 - dx) + data[i11 + c] * dx;
    out[c] = top * (1 - dy) + bottom * dy;
  }
  return out;
}

export async function warpQuad(sourceCanvas, corners, maxEdge = 2400, onProgress) {
  const ordered = orderCorners(corners);
  if (quadArea(ordered) < 800) {
    throw new Error("The selected corners do not form a usable page.");
  }
  const [tl, tr, br, bl] = ordered;
  let outW = Math.max(dist(tl, tr), dist(bl, br));
  let outH = Math.max(dist(tl, bl), dist(tr, br));
  outW = Math.max(32, Math.round(outW));
  outH = Math.max(32, Math.round(outH));
  const edge = Math.max(outW, outH);
  if (edge > maxEdge) {
    const scale = maxEdge / edge;
    outW = Math.max(32, Math.round(outW * scale));
    outH = Math.max(32, Math.round(outH * scale));
  }
  const destination = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];
  const h = homography(destination, ordered);
  if (!h) throw new Error("Could not compute a perspective transform for these corners.");

  const srcCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
  const src = srcCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
  const output = document.createElement("canvas");
  output.width = outW;
  output.height = outH;
  const outCtx = output.getContext("2d", { willReadFrequently: true });
  const image = outCtx.createImageData(outW, outH);
  const pixels = image.data;

  for (let y = 0; y < outH; y += 1) {
    for (let x = 0; x < outW; x += 1) {
      const [sx, sy] = applyH(h, x, y);
      const rgba = sampleBilinear(src.data, src.width, src.height, sx, sy);
      const i = (y * outW + x) * 4;
      pixels[i] = rgba[0];
      pixels[i + 1] = rgba[1];
      pixels[i + 2] = rgba[2];
      pixels[i + 3] = 255;
    }
    if (onProgress && y % 40 === 0) {
      onProgress(y / outH);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  outCtx.putImageData(image, 0, 0);
  if (onProgress) onProgress(1);
  return output;
}

function defaultCorners(width, height) {
  const insetX = width * 0.06;
  const insetY = height * 0.06;
  return [
    { x: insetX, y: insetY },
    { x: width - 1 - insetX, y: insetY },
    { x: width - 1 - insetX, y: height - 1 - insetY },
    { x: insetX, y: height - 1 - insetY },
  ];
}

export function detectDocumentCorners(sourceCanvas) {
  const maxEdge = 480;
  const scale = Math.min(1, maxEdge / Math.max(sourceCanvas.width, sourceCanvas.height));
  const w = Math.max(16, Math.round(sourceCanvas.width * scale));
  const h = Math.max(16, Math.round(sourceCanvas.height * scale));
  const small = document.createElement("canvas");
  small.width = w;
  small.height = h;
  const ctx = small.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(sourceCanvas, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  for (let i = 0, p = 0; p < gray.length; p += 1, i += 4) {
    gray[p] = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
  }
  const mag = new Float32Array(w * h);
  let hi = 0;
  for (let y = 2; y < h - 2; y += 1) {
    for (let x = 2; x < w - 2; x += 1) {
      const gx =
        -gray[(y - 1) * w + (x - 1)] +
        gray[(y - 1) * w + (x + 1)] +
        -2 * gray[y * w + (x - 1)] +
        2 * gray[y * w + (x + 1)] +
        -gray[(y + 1) * w + (x - 1)] +
        gray[(y + 1) * w + (x + 1)];
      const gy =
        -gray[(y - 1) * w + (x - 1)] -
        2 * gray[(y - 1) * w + x] -
        gray[(y - 1) * w + (x + 1)] +
        gray[(y + 1) * w + (x - 1)] +
        2 * gray[(y + 1) * w + x] +
        gray[(y + 1) * w + (x + 1)];
      const value = Math.hypot(gx, gy);
      mag[y * w + x] = value;
      if (value > hi) hi = value;
    }
  }
  const threshold = Math.max(40, hi * 0.28);
  const sectors = [[], [], [], []];
  for (let y = 3; y < h - 3; y += 1) {
    for (let x = 3; x < w - 3; x += 1) {
      if (mag[y * w + x] < threshold) continue;
      const angle = Math.atan2(y - h / 2, x - w / 2);
      let sector = 3;
      if (angle < -Math.PI / 2) sector = 0;
      else if (angle < 0) sector = 1;
      else if (angle < Math.PI / 2) sector = 2;
      const dx = x - w / 2;
      const dy = y - h / 2;
      sectors[sector].push({ x, y, d: dx * dx + dy * dy });
    }
  }
  if (sectors.some((bucket) => bucket.length < 8)) {
    return defaultCorners(sourceCanvas.width, sourceCanvas.height);
  }
  const picks = sectors.map((bucket) => bucket.reduce((best, point) => (point.d > best.d ? point : best)));
  return orderCorners(
    picks.map((point) => ({
      x: point.x / scale,
      y: point.y / scale,
    }))
  );
}

export class PageCropper {
  constructor(canvas, loupe) {
    this.canvas = canvas;
    this.loupe = loupe;
    this.ctx = canvas.getContext("2d");
    this.loupeCtx = loupe.getContext("2d");
    this.raster = null;
    this.corners = [];
    this.dragIndex = -1;
    this.scale = 1;
    this.offsetX = 0;
    this.offsetY = 0;
    this.onChange = null;
    this._bind();
  }

  _bind() {
    const start = (event) => {
      const point = this._eventPoint(event);
      const index = this._hitCorner(point.x, point.y);
      if (index < 0) return;
      this.dragIndex = index;
      this.canvas.setPointerCapture(event.pointerId);
      this._showLoupe(event, this.corners[index]);
    };
    const move = (event) => {
      if (this.dragIndex < 0) return;
      const point = this._eventPoint(event);
      const image = this._toImage(point.x, point.y);
      const width = this.raster.width;
      const height = this.raster.height;
      this.corners[this.dragIndex] = {
        x: Math.min(width - 1, Math.max(0, image.x)),
        y: Math.min(height - 1, Math.max(0, image.y)),
      };
      this.draw();
      this._showLoupe(event, this.corners[this.dragIndex]);
      if (this.onChange) this.onChange(this.corners);
    };
    const end = (event) => {
      if (this.dragIndex < 0) return;
      this.dragIndex = -1;
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
      this.loupe.hidden = true;
    };
    this.canvas.addEventListener("pointerdown", start);
    this.canvas.addEventListener("pointermove", move);
    this.canvas.addEventListener("pointerup", end);
    this.canvas.addEventListener("pointercancel", end);
  }

  load(sourceCanvas, corners) {
    const raster = document.createElement("canvas");
    raster.width = sourceCanvas.width;
    raster.height = sourceCanvas.height;
    raster.getContext("2d").drawImage(sourceCanvas, 0, 0);
    this.raster = raster;
    this.corners = corners ? orderCorners(corners.map((p) => ({ ...p }))) : this.autoDetect();
    this.resize();
  }

  resize() {
    if (!this.raster) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.round(rect.height * dpr));
    this.scale = Math.min(
      this.canvas.width / this.raster.width,
      this.canvas.height / this.raster.height
    );
    this.offsetX = (this.canvas.width - this.raster.width * this.scale) / 2;
    this.offsetY = (this.canvas.height - this.raster.height * this.scale) / 2;
    this.draw();
  }

  autoDetect() {
    this.corners = detectDocumentCorners(this.raster);
    this.draw();
    if (this.onChange) this.onChange(this.corners);
    return this.corners;
  }

  resetCorners() {
    this.corners = defaultCorners(this.raster.width, this.raster.height);
    this.draw();
    if (this.onChange) this.onChange(this.corners);
  }

  rotate(direction) {
    const src = this.raster;
    const w = src.width;
    const h = src.height;
    const next = document.createElement("canvas");
    next.width = h;
    next.height = w;
    const ctx = next.getContext("2d");
    if (direction > 0) {
      ctx.translate(h, 0);
      ctx.rotate(Math.PI / 2);
    } else {
      ctx.translate(0, w);
      ctx.rotate(-Math.PI / 2);
    }
    ctx.drawImage(src, 0, 0);
    const moved = this.corners.map((point) => {
      if (direction > 0) {
        return {
          x: Math.min(h - 1, Math.max(0, h - point.y)),
          y: Math.min(w - 1, Math.max(0, point.x)),
        };
      }
      return {
        x: Math.min(h - 1, Math.max(0, point.y)),
        y: Math.min(w - 1, Math.max(0, w - point.x)),
      };
    });
    this.raster = next;
    this.corners = orderCorners(moved);
    this.resize();
    if (this.onChange) this.onChange(this.corners);
  }

  exportRaw() {
    return this.raster;
  }

  getCorners() {
    return this.corners.map((point) => ({ x: point.x, y: point.y }));
  }

  async warp(maxEdge, onProgress) {
    return warpQuad(this.raster, this.corners, maxEdge, onProgress);
  }

  draw() {
    if (!this.raster) return;
    const ctx = this.ctx;
    const { width, height } = this.canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(
      this.raster,
      this.offsetX,
      this.offsetY,
      this.raster.width * this.scale,
      this.raster.height * this.scale
    );
    const view = this.corners.map((point) => this._toView(point.x, point.y));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.moveTo(view[0].x, view[0].y);
    for (let i = 1; i < 4; i += 1) ctx.lineTo(view[i].x, view[i].y);
    ctx.closePath();
    ctx.fillStyle = "rgba(15, 23, 36, 0.45)";
    ctx.fill("evenodd");
    ctx.restore();

    ctx.beginPath();
    view.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y);
      else ctx.lineTo(point.x, point.y);
    });
    ctx.closePath();
    ctx.lineWidth = 2.5 * (window.devicePixelRatio || 1);
    ctx.strokeStyle = "#7eb6ff";
    ctx.stroke();

    const radius = 9 * (window.devicePixelRatio || 1);
    view.forEach((point) => {
      ctx.beginPath();
      ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      ctx.lineWidth = 3 * (window.devicePixelRatio || 1);
      ctx.strokeStyle = "#2f6fed";
      ctx.stroke();
    });
  }

  _eventPoint(event) {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    return {
      x: ((event.clientX - rect.left) / rect.width) * this.canvas.width,
      y: ((event.clientY - rect.top) / rect.height) * this.canvas.height,
      dpr,
    };
  }

  _toImage(x, y) {
    return {
      x: (x - this.offsetX) / this.scale,
      y: (y - this.offsetY) / this.scale,
    };
  }

  _toView(x, y) {
    return {
      x: x * this.scale + this.offsetX,
      y: y * this.scale + this.offsetY,
    };
  }

  _hitCorner(x, y) {
    const radius = 22 * (window.devicePixelRatio || 1);
    let best = -1;
    let bestDist = radius * radius;
    this.corners.forEach((corner, index) => {
      const view = this._toView(corner.x, corner.y);
      const dd = (view.x - x) ** 2 + (view.y - y) ** 2;
      if (dd <= bestDist) {
        bestDist = dd;
        best = index;
      }
    });
    return best;
  }

  _showLoupe(event, imagePoint) {
    const size = this.loupe.width;
    const zoom = 2.5;
    const src = size / zoom;
    const ctx = this.loupeCtx;
    ctx.clearRect(0, 0, size, size);
    ctx.save();
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, size / 2 - 1, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(
      this.raster,
      imagePoint.x - src / 2,
      imagePoint.y - src / 2,
      src,
      src,
      0,
      0,
      size,
      size
    );
    ctx.restore();
    ctx.strokeStyle = "rgba(47, 111, 237, 0.95)";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(size / 2, 18);
    ctx.lineTo(size / 2, size - 18);
    ctx.moveTo(18, size / 2);
    ctx.lineTo(size - 18, size / 2);
    ctx.stroke();

    const margin = 12;
    let left = event.clientX - size / 2;
    let top = event.clientY - size - 28;
    if (top < margin) top = event.clientY + 28;
    left = Math.min(window.innerWidth - size - margin, Math.max(margin, left));
    top = Math.min(window.innerHeight - size - margin, Math.max(margin, top));
    this.loupe.style.left = `${left}px`;
    this.loupe.style.top = `${top}px`;
    this.loupe.hidden = false;
  }
}
