import type { FrameSample, Region } from "@marin/host";
import {
  LOGO_MAX_DP,
  MAX_EFFECTIVE_DP,
  c8ToYc48,
  clampI16,
  y8ToYc48,
  type LogoData,
} from "./lgd";

export const MAX_REGION_PIXELS = 512 * 512;
/** QuickJS 64 MiB ヒープ上限に対し、有効フレーム保持プールを最大 24 MiB・最大 600 枚まで許容する。 */
export const MAX_SAMPLE_BUFFER_BYTES = 24 * 1024 * 1024;
export const MAX_CLEAN_BUFFER_FRAMES = 600;

/**
 * QuickJS の 1 ターンあたり CPU 上限 (500ms) に対して十分な余裕を持たせ、
 * 1 回の同期実行スライスを最大 30ms 以内に抑える。
 */
const MAX_SYNC_SLICE_MS = 30;
/** 背景平面 (3 パラメータ) の推定に使う最大標本点数。 */
const MAX_PLANE_SAMPLE_POINTS = 240;

const Y8_LUT = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = y8ToYc48(i);
  return lut;
})();

const C8_LUT = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = c8ToYc48(i);
  return lut;
})();

export interface ExtractionOptions {
  /** 抽出ロゴに付与する名前。 */
  name: string;
  /** サンプル領域のデコードフレーム上の左上座標とサイズ。 */
  region: Region;
  /** デコードフレーム全体の解像度（端の黒帯除外に使用、不明時は null）。 */
  frameSize?: { width: number; height: number } | null;
  /** モノクロ透かしロゴとして色差 (Cb/Cr) を 0 に固定するか。 */
  monoLogo?: boolean;
  /** 背景ノイズを 0 に落とす最小 dp 閾値 (0..80, 既定 14 = 1.4%)。 */
  noiseFloorDp?: number;
  /** 抽出後にロゴ外周の余白を自動トリミングするか (既定 true)。 */
  autoCrop?: boolean;
  /** QuickJS の 500ms 呼び出し予算を超えないための非同期 yield を行うか (既定 true)。 */
  yieldBetweenPasses?: boolean;
  /** 進行状況コールバック (0..100)。 */
  onProgress?: (percent: number, stage: string) => void;
}

export type ExtractionQuality = "good" | "low-contrast" | "low-frames" | "empty";

export interface ExtractionResult {
  logo: LogoData;
  /** サンプル領域内でのトリミング矩形（プレビュー枠表示用）。 */
  localBox: { x: number; y: number; width: number; height: number };
  /** 除去前後プレビューに適した中間輝度の代表フレーム番号。 */
  previewFrameIndex: number;
  totalFrames: number;
  usedFrames: number;
  /** 有効フレームの背景輝度レンジ (0..100%)。大きいほど推定精度が高い。 */
  lumaSpreadPercent: number;
  maxDp: number;
  activePixels: number;
  quality: ExtractionQuality;
  message: string;
}

export function roundEven(v: number): number {
  return Math.trunc(v) & ~1;
}

export function sanitizeRegion(
  region: Region,
  frameSize?: { width: number; height: number } | null,
): Region {
  const maxW = frameSize ? Math.max(16, roundEven(frameSize.width)) : 16384;
  const maxH = frameSize ? Math.max(16, roundEven(frameSize.height)) : 16384;

  let width = Math.max(16, Math.min(maxW, Math.round(region.width)));
  let height = Math.max(16, Math.min(maxH, Math.round(region.height)));
  // samplingRegion で各辺が最大 1px 広がっても上限に収める
  if ((width + 2) * (height + 2) > MAX_REGION_PIXELS) {
    const scale = Math.sqrt(MAX_REGION_PIXELS / ((width + 2) * (height + 2)));
    width = Math.max(16, Math.floor((width + 2) * scale) - 2);
    height = Math.max(16, Math.floor((height + 2) * scale) - 2);
  }

  const x = Math.max(0, Math.min(Math.max(0, maxW - width), Math.round(region.x)));
  const y = Math.max(0, Math.min(Math.max(0, maxH - height), Math.round(region.y)));
  return { x, y, width, height };
}

/**
 * 選択範囲を包む偶数境界の領域。`sampleFrames` が yuv420p のために揃える範囲と一致する。
 */
export function samplingRegion(region: Region): Region {
  const x = roundEven(region.x);
  const y = roundEven(region.y);
  const right = roundEven(region.x + region.width + 1);
  const bottom = roundEven(region.y + region.height + 1);
  return { x, y, width: right - x, height: bottom - y };
}

/**
 * 表示サイズ `view` 上でのドラッグの始点・終点を、フレーム座標の領域に変換する。
 * 16px 未満の選択はクリックとみなして `null` を返す。
 */
export function regionFromDrag(
  start: { x: number; y: number },
  end: { x: number; y: number },
  view: { width: number; height: number },
  frameSize: { width: number; height: number },
): Region | null {
  if (view.width <= 0 || view.height <= 0) return null;
  const toFrameX = (v: number) =>
    (Math.max(0, Math.min(view.width, v)) * frameSize.width) / view.width;
  const toFrameY = (v: number) =>
    (Math.max(0, Math.min(view.height, v)) * frameSize.height) / view.height;
  const x0 = toFrameX(Math.min(start.x, end.x));
  const x1 = toFrameX(Math.max(start.x, end.x));
  const y0 = toFrameY(Math.min(start.y, end.y));
  const y1 = toFrameY(Math.max(start.y, end.y));
  if (x1 - x0 < 16 || y1 - y0 < 16) return null;
  return sanitizeRegion({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, frameSize);
}

function estimateBorderScore(frame: FrameSample): { bucket: number; roughness: number } {
  const w = frame.width;
  const h = frame.height;
  const data = frame.data;
  const vals = new Float32Array(256);
  let count = 0;
  // 偶数ストライドによる高周波テクスチャのエイリアシングを避けるため奇数ステップで外周 4 辺を走査する
  const stepX = Math.max(1, Math.floor(w / 48)) | 1;
  const stepY = Math.max(1, Math.floor(h / 48)) | 1;
  const topY = Math.min(h - 1, 2);
  const botY = Math.max(0, h - 3);
  const leftX = Math.min(w - 1, 2);
  const rightX = Math.max(0, w - 3);
  let sum = 0;

  for (let px = 0; px < w && count < 128; px += stepX) {
    const vTop = data[topY * w + px];
    vals[count++] = vTop;
    sum += vTop;
    if (botY !== topY && count < 128) {
      const vBot = data[botY * w + px];
      vals[count++] = vBot;
      sum += vBot;
    }
  }
  for (let py = 0; py < h && count < 256; py += stepY) {
    const vLeft = data[py * w + leftX];
    vals[count++] = vLeft;
    sum += vLeft;
    if (rightX !== leftX && count < 256) {
      const vRight = data[py * w + rightX];
      vals[count++] = vRight;
      sum += vRight;
    }
  }

  if (count === 0) return { bucket: 8, roughness: 0 };
  const mean = sum / count;
  let absDiff = 0;
  for (let i = 0; i < count; i++) {
    absDiff += Math.abs(vals[i] - mean);
  }
  const roughness = absDiff / count;
  const bucket = Math.max(0, Math.min(15, Math.floor(((mean - 16) / 220) * 16)));
  return { bucket, roughness };
}

/**
 * AviUtl `logoscan` と同様に大量フレームをスキャンした際、外周の背景が荒れているフレームよりも
 * 平坦で綺麗な有効フレームを優先し、16 段階の輝度バケット全体へ均等に保持する。
 */
export function mergeSampleBuffer(
  existing: FrameSample[],
  incoming: FrameSample[],
  maxBytes = MAX_SAMPLE_BUFFER_BYTES,
  maxFramesCap = MAX_CLEAN_BUFFER_FRAMES,
): FrameSample[] {
  if (incoming.length === 0) return existing;
  const targetW = incoming[0].width;
  const targetH = incoming[0].height;
  const compatible = existing.filter((f) => f.width === targetW && f.height === targetH);
  const combined = [...compatible, ...incoming];
  const bytesPerFrame = Math.max(1, incoming[0].data.byteLength);
  const maxFrames = Math.min(maxFramesCap, Math.max(8, Math.floor(maxBytes / bytesPerFrame)));

  // 外周の空間ばらつきが極端に大きいフレーム (roughness > 42 ≒ YC48 MAD > 600) は、
  // 十分な枚数がある場合は事前除外して有効フレーム密度を高める
  const scores = combined.map(estimateBorderScore);
  let candidates = combined.map((_, idx) => idx);
  const cleanEnough = candidates.filter((idx) => scores[idx].roughness <= 42);
  if (cleanEnough.length >= Math.min(32, combined.length)) {
    candidates = cleanEnough;
  }

  if (candidates.length <= maxFrames) {
    return candidates.map((idx) => combined[idx]);
  }

  // 各バケット内で背景が荒い順 (roughness 降順) に並べ、最も枚数が多いバケットの最も荒いフレームから落とす
  const buckets: number[][] = Array.from({ length: 16 }, () => []);
  for (const idx of candidates) {
    buckets[scores[idx].bucket].push(idx);
  }
  for (let b = 0; b < 16; b++) {
    buckets[b].sort((a, c) => scores[c].roughness - scores[a].roughness);
  }

  let total = candidates.length;
  const removed = new Uint8Array(combined.length);
  while (total > maxFrames) {
    let largestBucket = -1;
    let largestLen = 0;
    for (let b = 0; b < 16; b++) {
      if (buckets[b].length > largestLen) {
        largestLen = buckets[b].length;
        largestBucket = b;
      }
    }
    if (largestBucket < 0 || largestLen === 0) break;
    const worstIdx = buckets[largestBucket].shift()!;
    removed[worstIdx] = 1;
    total--;
  }

  return candidates.filter((idx) => removed[idx] === 0).map((idx) => combined[idx]);
}

interface PlaneFit {
  c0: number;
  cx: number;
  cy: number;
  mad: number;
}

function subsampleCoordinates(
  xs: Int16Array,
  ys: Int16Array,
  count: number,
  maxPoints = MAX_PLANE_SAMPLE_POINTS,
): { xs: Int16Array; ys: Int16Array; count: number } {
  if (count <= maxPoints) {
    return { xs: xs.subarray(0, count), ys: ys.subarray(0, count), count };
  }
  const outXs = new Int16Array(maxPoints);
  const outYs = new Int16Array(maxPoints);
  const stride = count / maxPoints;
  for (let i = 0; i < maxPoints; i++) {
    const src = Math.min(count - 1, Math.floor(i * stride));
    outXs[i] = xs[src];
    outYs[i] = ys[src];
  }
  return { xs: outXs, ys: outYs, count: maxPoints };
}

function medianInPlace(arr: Float32Array, len: number): number {
  if (len <= 0) return 0;
  const sub = arr.subarray(0, len);
  sub.sort();
  const mid = len >> 1;
  return (len & 1) === 1 ? sub[mid] : 0.5 * (sub[mid - 1] + sub[mid]);
}

function fitRobustPlane(
  xs: Int16Array,
  ys: Int16Array,
  vals: Float32Array,
  count: number,
  centerX: number,
  centerY: number,
  scratchAbs: Float32Array,
  scratchWeights: Float32Array,
): PlaneFit {
  if (count <= 0) {
    return { c0: 0, cx: 0, cy: 0, mad: 9999 };
  }
  scratchWeights.fill(1, 0, count);
  let c0 = 0;
  let cx = 0;
  let cy = 0;

  for (let iter = 0; iter < 3; iter++) {
    let sw = 0;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let sxx = 0;
    let sxy = 0;
    let syy = 0;
    let sxz = 0;
    let syz = 0;

    for (let i = 0; i < count; i++) {
      const w = scratchWeights[i];
      if (w <= 1e-6) continue;
      const dx = xs[i] - centerX;
      const dy = ys[i] - centerY;
      const z = vals[i];
      sw += w;
      sx += w * dx;
      sy += w * dy;
      sz += w * z;
      sxx += w * dx * dx;
      sxy += w * dx * dy;
      syy += w * dy * dy;
      sxz += w * dx * z;
      syz += w * dy * z;
    }

    if (sw <= 1e-6) break;
    const mx = sx / sw;
    const my = sy / sw;
    const mz = sz / sw;

    const cxx = sxx - sw * mx * mx + 1.0;
    const cxy = sxy - sw * mx * my;
    const cyy = syy - sw * my * my + 1.0;
    const cxz = sxz - sw * mx * mz;
    const cyz = syz - sw * my * mz;
    const det = cxx * cyy - cxy * cxy;

    if (Math.abs(det) > 1e-6) {
      cx = (cyy * cxz - cxy * cyz) / det;
      cy = (cxx * cyz - cxy * cxz) / det;
    } else {
      cx = 0;
      cy = 0;
    }
    c0 = mz - cx * mx - cy * my;

    if (iter < 2) {
      for (let i = 0; i < count; i++) {
        const pred = c0 + cx * (xs[i] - centerX) + cy * (ys[i] - centerY);
        scratchAbs[i] = Math.abs(vals[i] - pred);
      }
      const mad = medianInPlace(scratchAbs, count);
      const huberDelta = Math.max(40, 1.4826 * mad * 1.5);
      for (let i = 0; i < count; i++) {
        const pred = c0 + cx * (xs[i] - centerX) + cy * (ys[i] - centerY);
        const r = Math.abs(vals[i] - pred);
        scratchWeights[i] = r <= huberDelta ? 1 : huberDelta / r;
      }
    }
  }

  for (let i = 0; i < count; i++) {
    const pred = c0 + cx * (xs[i] - centerX) + cy * (ys[i] - centerY);
    scratchAbs[i] = Math.abs(vals[i] - pred);
  }
  const mad = medianInPlace(scratchAbs, count);
  return { c0, cx, cy, mad };
}

export function yieldTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function buildBorderCoordinates(
  w: number,
  h: number,
  region: Region,
  frameSize?: { width: number; height: number } | null,
): { xs: Int16Array; ys: Int16Array; count: number } {
  const thickness = Math.max(2, Math.min(6, Math.floor(Math.min(w, h) / 6)));
  const edgeSkip = 6;
  const maxPts = w * h;
  const xs = new Int16Array(maxPts);
  const ys = new Int16Array(maxPts);
  let count = 0;

  for (let py = 0; py < h; py++) {
    const frameY = region.y + py;
    if (frameSize && (frameY < edgeSkip || frameY >= frameSize.height - edgeSkip)) {
      continue;
    }
    for (let px = 0; px < w; px++) {
      const isBorder =
        px < thickness || px >= w - thickness || py < thickness || py >= h - thickness;
      if (!isBorder) continue;
      const frameX = region.x + px;
      if (frameSize && (frameX < edgeSkip || frameX >= frameSize.width - edgeSkip)) {
        continue;
      }
      xs[count] = px;
      ys[count] = py;
      count++;
    }
  }

  if (count < 16) {
    count = 0;
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        if (px < thickness || px >= w - thickness || py < thickness || py >= h - thickness) {
          xs[count] = px;
          ys[count] = py;
          count++;
        }
      }
    }
  }
  return subsampleCoordinates(xs, ys, count, MAX_PLANE_SAMPLE_POINTS);
}

const regResult = new Float64Array(2);

/**
 * IRLS 付き重み付き単回帰 `O = a * B + b` を計算し `regResult[0]=a, regResult[1]=b` に書き込む。
 */
function regressPixelChannel(
  bgArr: Float32Array,
  obsArr: Float32Array,
  baseWeights: Float32Array,
  workWeights: Float32Array,
  n: number,
  priorSlope = 0,
  priorStrength = 0,
): void {
  for (let i = 0; i < n; i++) {
    workWeights[i] = baseWeights[i];
  }

  let slope = priorStrength > 0 ? priorSlope : 1;
  let intercept = 0;

  for (let iter = 0; iter < 3; iter++) {
    let sw = 0;
    let sb = 0;
    let so = 0;
    for (let i = 0; i < n; i++) {
      const w = workWeights[i];
      if (w <= 1e-6) continue;
      sw += w;
      sb += w * bgArr[i];
      so += w * obsArr[i];
    }
    if (sw <= 1e-6) {
      regResult[0] = 1;
      regResult[1] = 0;
      return;
    }

    const mb = sb / sw;
    const mo = so / sw;
    let sbb = 0;
    let sbo = 0;
    for (let i = 0; i < n; i++) {
      const w = workWeights[i];
      if (w <= 1e-6) continue;
      const db = bgArr[i] - mb;
      sbb += w * db * db;
      sbo += w * db * (obsArr[i] - mo);
    }

    const denom = sbb + priorStrength;
    if (denom <= 1e-3) {
      slope = priorStrength > 0 ? priorSlope : 1;
    } else {
      slope = (sbo + priorStrength * priorSlope) / denom;
    }
    if (slope < 0.001) slope = 0.001;
    if (slope > 1.0) slope = 1.0;
    intercept = mo - slope * mb;

    if (iter < 2) {
      const delta = 160;
      for (let i = 0; i < n; i++) {
        const diff = obsArr[i] - (slope * bgArr[i] + intercept);
        const r = diff < 0 ? -diff : diff;
        workWeights[i] = r <= delta ? baseWeights[i] : (baseWeights[i] * delta) / r;
      }
    }
  }

  regResult[0] = slope;
  regResult[1] = intercept;
}

/**
 * 複数フレームの `FrameSample` (yuv420p) から 2 パス IRLS 回帰により
 * 半透明ロゴの透過度 (`dp`) とロゴ色 (`YC48`) を推定する。
 * QuickJS の 500ms CPU 制限に到達しないよう、実時間 35ms ごとにイベントループへ制御を返す。
 */
export async function extractTransparentLogo(
  samples: FrameSample[],
  options: ExtractionOptions,
): Promise<ExtractionResult> {
  const totalFrames = samples.length;
  if (totalFrames < 4) {
    throw new Error("フレーム数が不足しています（最低 4 フレーム以上必要です）。");
  }

  const w = samples[0].width;
  const h = samples[0].height;
  const validSamples = samples.filter(
    (s) => s.width === w && s.height === h && s.data.byteLength === (w * h * 3) / 2,
  );
  if (validSamples.length < 4) {
    throw new Error("同一解像度の有効なサンプルフレームが不足しています。");
  }

  const region = {
    x: roundEven(options.region.x),
    y: roundEven(options.region.y),
    width: w,
    height: h,
  };
  const shouldYield = options.yieldBetweenPasses !== false;
  const onProgress = options.onProgress;
  let sliceStart = Date.now();

  async function maybeYield(percent: number, stage: string): Promise<void> {
    if (!shouldYield) return;
    if (Date.now() - sliceStart >= MAX_SYNC_SLICE_MS) {
      onProgress?.(percent, stage);
      await yieldTurn();
      sliceStart = Date.now();
    }
  }

  const centerX = w * 0.5;
  const centerY = h * 0.5;

  // --- Pass 1: 外周標本点 (最大 240 点) から各フレームの背景輝度平面と平坦度重みを推定 ---
  const border = buildBorderCoordinates(w, h, region, options.frameSize);
  const m = validSamples.length;
  const borderVals = new Float32Array(border.count);
  const scratchAbs = new Float32Array(Math.max(border.count, m, MAX_PLANE_SAMPLE_POINTS));
  const scratchW = new Float32Array(Math.max(border.count, m, MAX_PLANE_SAMPLE_POINTS));

  const p1C0 = new Float32Array(m);
  const p1Cx = new Float32Array(m);
  const p1Cy = new Float32Array(m);
  const p1Mad = new Float32Array(m);

  const sampleDatas = validSamples.map((s) => s.data);

  for (let t = 0; t < m; t++) {
    const data = sampleDatas[t];
    for (let i = 0; i < border.count; i++) {
      borderVals[i] = Y8_LUT[data[border.ys[i] * w + border.xs[i]]];
    }
    const fit = fitRobustPlane(
      border.xs,
      border.ys,
      borderVals,
      border.count,
      centerX,
      centerY,
      scratchAbs,
      scratchW,
    );
    p1C0[t] = fit.c0;
    p1Cx[t] = fit.cx;
    p1Cy[t] = fit.cy;
    p1Mad[t] = fit.mad;
    await maybeYield(Math.round((t / m) * 10), "背景平面を推定中");
  }

  const frameWeights = new Float32Array(m);
  const bucketCounts = new Int32Array(16);
  const frameBuckets = new Uint8Array(m);
  let usedFrames = 0;

  for (let t = 0; t < m; t++) scratchAbs[t] = p1Mad[t];
  const medianMad = medianInPlace(scratchAbs, m);
  const madCutoff = Math.max(420, medianMad * 3.0);

  for (let t = 0; t < m; t++) {
    if (p1Mad[t] > madCutoff && m >= 12) {
      frameWeights[t] = 0;
      continue;
    }
    const ratio = p1Mad[t] / 150;
    frameWeights[t] = 1 / (1 + ratio * ratio);
    usedFrames++;
    const b = Math.max(0, Math.min(15, Math.floor((p1C0[t] / 4096) * 16)));
    frameBuckets[t] = b;
    bucketCounts[b]++;
  }

  if (usedFrames < 4) {
    usedFrames = m;
    bucketCounts.fill(0);
    for (let t = 0; t < m; t++) {
      const ratio = p1Mad[t] / 300;
      frameWeights[t] = 1 / (1 + ratio * ratio);
      const b = Math.max(0, Math.min(15, Math.floor((p1C0[t] / 4096) * 16)));
      frameBuckets[t] = b;
      bucketCounts[b]++;
    }
  }

  const activeLumas: number[] = [];
  let sumWeights = 0;
  for (let t = 0; t < m; t++) {
    if (frameWeights[t] > 0) {
      const cnt = Math.max(1, bucketCounts[frameBuckets[t]]);
      frameWeights[t] /= Math.sqrt(cnt);
      sumWeights += frameWeights[t];
      activeLumas.push(p1C0[t]);
    }
  }
  activeLumas.sort((a, b) => a - b);
  const p10 = activeLumas[Math.floor(activeLumas.length * 0.1)] ?? 0;
  const p90 =
    activeLumas[Math.min(activeLumas.length - 1, Math.floor(activeLumas.length * 0.9))] ?? 0;
  const minLuma = activeLumas[0] ?? 0;
  const maxLuma = activeLumas[activeLumas.length - 1] ?? 0;
  const effectiveSpan = Math.max(p90 - p10, (maxLuma - minLuma) * 0.85);
  const lumaSpreadPercent = Math.max(0, Math.min(100, Math.round((effectiveSpan / 4096) * 100)));

  let previewFrameIndex = 0;
  let bestPreviewScore = Infinity;
  for (let t = 0; t < m; t++) {
    const score = Math.abs(p1C0[t] - 2048) * 0.4 + p1Mad[t] * 2.5;
    if (score < bestPreviewScore) {
      bestPreviewScore = score;
      previewFrameIndex = t;
    }
  }

  // --- Pass 1 粗推定: 2 段 Huber IRLS で外れ値フレームを抑えつつロゴ境界を正確に特定 ---
  const alphaPass1 = new Float32Array(w * h);
  const bgBuf = new Float32Array(m);
  const obsBuf1 = new Float32Array(m);
  const workW1 = new Float32Array(m);

  for (let py = 0; py < h; py++) {
    const dy = py - centerY;
    const rowOffset = py * w;
    for (let px = 0; px < w; px++) {
      const dx = px - centerX;
      const idx = rowOffset + px;
      for (let t = 0; t < m; t++) {
        bgBuf[t] = p1C0[t] + p1Cx[t] * dx + p1Cy[t] * dy;
        obsBuf1[t] = Y8_LUT[sampleDatas[t][idx]];
      }
      regressPixelChannel(bgBuf, obsBuf1, frameWeights, workW1, m);
      alphaPass1[idx] = Math.max(0, 1 - regResult[0]);
    }
    await maybeYield(10 + Math.round(((py + 1) / h) * 35), "ロゴ位置を検出中");
  }

  const noiseFloorDp = Math.max(4, Math.min(80, options.noiseFloorDp ?? 14));
  const detectThreshold = Math.max(0.018, (noiseFloorDp + 4) / LOGO_MAX_DP);

  const fgMask = new Uint8Array(w * h);
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      const idx = py * w + px;
      if (alphaPass1[idx] < detectThreshold) continue;
      let neighbors = 0;
      for (let ny = Math.max(0, py - 1); ny <= Math.min(h - 1, py + 1); ny++) {
        for (let nx = Math.max(0, px - 1); nx <= Math.min(w - 1, px + 1); nx++) {
          if ((nx !== px || ny !== py) && alphaPass1[ny * w + nx] >= detectThreshold * 0.75) {
            neighbors++;
          }
        }
      }
      if (neighbors >= 1 || alphaPass1[idx] >= detectThreshold * 2) {
        fgMask[idx] = 1;
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    const emptyW = Math.min(w, 32);
    const emptyH = Math.min(h, 32);
    return {
      logo: {
        name: options.name,
        x: region.x,
        y: region.y,
        width: emptyW,
        height: emptyH,
        pixels: new Int16Array(emptyW * emptyH * 6),
      },
      localBox: { x: 0, y: 0, width: emptyW, height: emptyH },
      previewFrameIndex,
      totalFrames,
      usedFrames,
      lumaSpreadPercent,
      maxDp: 0,
      activePixels: 0,
      quality: "empty",
      message:
        lumaSpreadPercent < 12
          ? "背景の明暗差が小さいためロゴを分離できませんでした。明るい場面と暗い場面で追加サンプリングしてください。"
          : "指定領域内に透過ロゴが検出されませんでした。位置・サイズを確認してください。",
    };
  }

  let cropX = 0;
  let cropY = 0;
  let cropW = w;
  let cropH = h;
  if (options.autoCrop !== false) {
    const pad = 4;
    cropX = Math.max(0, roundEven(minX - pad));
    cropY = Math.max(0, roundEven(minY - pad));
    const right = Math.min(w, roundEven(maxX + pad + 3));
    const bottom = Math.min(h, roundEven(maxY + pad + 3));
    cropW = Math.max(4, right - cropX);
    cropH = Math.max(4, bottom - cropY);
  }

  // --- Pass 2: ロゴ周囲リング標本点 (最大 240 点に間引き) から Y / Cb / Cr の局所背景平面を推定 ---
  const dilatedFg = new Uint8Array(w * h);
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      if (fgMask[py * w + px] === 0) continue;
      for (let ny = Math.max(0, py - 3); ny <= Math.min(h - 1, py + 3); ny++) {
        for (let nx = Math.max(0, px - 3); nx <= Math.min(w - 1, px + 3); nx++) {
          dilatedFg[ny * w + nx] = 1;
        }
      }
    }
  }

  const ringMargin = 18;
  const rx0 = Math.max(0, cropX - ringMargin);
  const ry0 = Math.max(0, cropY - ringMargin);
  const rx1 = Math.min(w - 1, cropX + cropW - 1 + ringMargin);
  const ry1 = Math.min(h - 1, cropY + cropH - 1 + ringMargin);
  const edgeSkip = 6;

  const rawRingXs = new Int16Array(w * h);
  const rawRingYs = new Int16Array(w * h);
  let rawRingCount = 0;
  for (let py = ry0; py <= ry1; py++) {
    const frameY = region.y + py;
    if (options.frameSize && (frameY < edgeSkip || frameY >= options.frameSize.height - edgeSkip)) {
      continue;
    }
    for (let px = rx0; px <= rx1; px++) {
      const frameX = region.x + px;
      if (options.frameSize && (frameX < edgeSkip || frameX >= options.frameSize.width - edgeSkip)) {
        continue;
      }
      const idx = py * w + px;
      if (dilatedFg[idx] === 0 && alphaPass1[idx] < detectThreshold * 0.8) {
        rawRingXs[rawRingCount] = px;
        rawRingYs[rawRingCount] = py;
        rawRingCount++;
      }
    }
  }

  const sampledRing =
    rawRingCount >= 24
      ? subsampleCoordinates(rawRingXs, rawRingYs, rawRingCount, MAX_PLANE_SAMPLE_POINTS)
      : border;
  const bgXs = sampledRing.xs;
  const bgYs = sampledRing.ys;
  const bgCount = sampledRing.count;
  const boxCenterX = cropX + cropW * 0.5;
  const boxCenterY = cropY + cropH * 0.5;

  const ringVals = new Float32Array(bgCount);
  const yC0 = new Float32Array(m);
  const yCx = new Float32Array(m);
  const yCy = new Float32Array(m);
  const uC0 = new Float32Array(m);
  const uCx = new Float32Array(m);
  const uCy = new Float32Array(m);
  const vC0 = new Float32Array(m);
  const vCx = new Float32Array(m);
  const vCy = new Float32Array(m);

  const yPlaneLen = w * h;
  const cw = w >> 1;
  const uvPlaneLen = cw * (h >> 1);

  for (let t = 0; t < m; t++) {
    const data = sampleDatas[t];
    for (let i = 0; i < bgCount; i++) {
      ringVals[i] = Y8_LUT[data[bgYs[i] * w + bgXs[i]]];
    }
    const fitY = fitRobustPlane(
      bgXs,
      bgYs,
      ringVals,
      bgCount,
      boxCenterX,
      boxCenterY,
      scratchAbs,
      scratchW,
    );
    yC0[t] = fitY.c0;
    yCx[t] = fitY.cx;
    yCy[t] = fitY.cy;

    if (!options.monoLogo) {
      for (let i = 0; i < bgCount; i++) {
        const cIdx = (bgYs[i] >> 1) * cw + (bgXs[i] >> 1);
        ringVals[i] = C8_LUT[data[yPlaneLen + cIdx]];
      }
      const fitU = fitRobustPlane(
        bgXs,
        bgYs,
        ringVals,
        bgCount,
        boxCenterX,
        boxCenterY,
        scratchAbs,
        scratchW,
      );
      uC0[t] = fitU.c0;
      uCx[t] = fitU.cx;
      uCy[t] = fitU.cy;

      for (let i = 0; i < bgCount; i++) {
        const cIdx = (bgYs[i] >> 1) * cw + (bgXs[i] >> 1);
        ringVals[i] = C8_LUT[data[yPlaneLen + uvPlaneLen + cIdx]];
      }
      const fitV = fitRobustPlane(
        bgXs,
        bgYs,
        ringVals,
        bgCount,
        boxCenterX,
        boxCenterY,
        scratchAbs,
        scratchW,
      );
      vC0[t] = fitV.c0;
      vCx[t] = fitV.cx;
      vCy[t] = fitV.cy;
    }
    await maybeYield(45 + Math.round(((t + 1) / m) * 15), "局所背景を再当てはめ中");
  }

  // --- Pass 2 本推定: トリミング済みロゴ矩形内のみ IRLS 回帰 ---
  const pixels = new Int16Array(cropW * cropH * 6);
  const obsBuf = new Float32Array(m);
  const workW = new Float32Array(m);
  const chromaPriorStrength = 40_000;
  let maxDp = 0;
  let activePixels = 0;

  for (let ly = 0; ly < cropH; ly++) {
    const py = cropY + ly;
    const dy = py - boxCenterY;
    for (let lx = 0; lx < cropW; lx++) {
      const px = cropX + lx;
      const dx = px - boxCenterX;
      const sampleIdx = py * w + px;

      for (let t = 0; t < m; t++) {
        bgBuf[t] = yC0[t] + yCx[t] * dx + yCy[t] * dy;
        obsBuf[t] = Y8_LUT[sampleDatas[t][sampleIdx]];
      }
      regressPixelChannel(bgBuf, obsBuf, frameWeights, workW, m);
      const slopeY = regResult[0];
      const interceptY = regResult[1];
      const alphaY = Math.max(0, Math.min(MAX_EFFECTIVE_DP / LOGO_MAX_DP, 1 - slopeY));
      let dpY = Math.round(alphaY * LOGO_MAX_DP);

      if (dpY < noiseFloorDp && dilatedFg[sampleIdx] === 0) {
        dpY = 0;
      } else if (dpY < Math.max(4, noiseFloorDp >> 1)) {
        dpY = 0;
      }

      const outBase = (ly * cropW + lx) * 6;
      if (dpY <= 0) {
        continue;
      }

      const effAlphaY = dpY / LOGO_MAX_DP;
      const logoY = clampI16(Math.max(-2048, Math.min(6144, interceptY / effAlphaY)));

      pixels[outBase] = dpY;
      pixels[outBase + 1] = logoY;
      if (dpY > maxDp) maxDp = dpY;
      activePixels++;

      if (options.monoLogo) {
        pixels[outBase + 2] = dpY;
        pixels[outBase + 3] = 0;
        pixels[outBase + 4] = dpY;
        pixels[outBase + 5] = 0;
      } else {
        const cSampleIdx = (py >> 1) * cw + (px >> 1);
        const priorSlope = 1 - effAlphaY;

        for (let t = 0; t < m; t++) {
          bgBuf[t] = uC0[t] + uCx[t] * dx + uCy[t] * dy;
          obsBuf[t] = C8_LUT[sampleDatas[t][yPlaneLen + cSampleIdx]];
        }
        regressPixelChannel(
          bgBuf,
          obsBuf,
          frameWeights,
          workW,
          m,
          priorSlope,
          chromaPriorStrength,
        );
        const alphaU = Math.max(0.001, Math.min(MAX_EFFECTIVE_DP / LOGO_MAX_DP, 1 - regResult[0]));
        const dpCb = Math.min(MAX_EFFECTIVE_DP, Math.max(1, Math.round(alphaU * LOGO_MAX_DP)));
        const logoCb = clampI16(Math.max(-2048, Math.min(2048, regResult[1] / alphaU)));

        for (let t = 0; t < m; t++) {
          bgBuf[t] = vC0[t] + vCx[t] * dx + vCy[t] * dy;
          obsBuf[t] = C8_LUT[sampleDatas[t][yPlaneLen + uvPlaneLen + cSampleIdx]];
        }
        regressPixelChannel(
          bgBuf,
          obsBuf,
          frameWeights,
          workW,
          m,
          priorSlope,
          chromaPriorStrength,
        );
        const alphaV = Math.max(0.001, Math.min(MAX_EFFECTIVE_DP / LOGO_MAX_DP, 1 - regResult[0]));
        const dpCr = Math.min(MAX_EFFECTIVE_DP, Math.max(1, Math.round(alphaV * LOGO_MAX_DP)));
        const logoCr = clampI16(Math.max(-2048, Math.min(2048, regResult[1] / alphaV)));

        pixels[outBase + 2] = dpCb;
        pixels[outBase + 3] = logoCb;
        pixels[outBase + 4] = dpCr;
        pixels[outBase + 5] = logoCr;
      }
    }
    await maybeYield(60 + Math.round(((ly + 1) / cropH) * 40), "透過度と色成分を算出中");
  }

  onProgress?.(100, "解析完了");

  let quality: ExtractionQuality = "good";
  let message = `抽出完了: ${cropW}×${cropH}px / 最大不透明度 ${(maxDp / 10).toFixed(1)}%`;
  if (activePixels === 0) {
    quality = "empty";
    message = "ノイズ閾値を超えるロゴ画素がありませんでした。";
  } else if (lumaSpreadPercent < 20) {
    quality = "low-contrast";
    message = `背景輝度幅が ${lumaSpreadPercent}% と狭いため、明暗の異なる場面へシークして「追加サンプリング」すると精度が向上します。`;
  } else if (usedFrames < 20) {
    quality = "low-frames";
    message = `有効フレームが ${usedFrames} 枚と少なめです。追加サンプリングでノイズを低減できます。`;
  }

  return {
    logo: {
      name: options.name,
      x: region.x + cropX,
      y: region.y + cropY,
      width: cropW,
      height: cropH,
      pixels,
    },
    localBox: { x: cropX, y: cropY, width: cropW, height: cropH },
    previewFrameIndex,
    totalFrames,
    usedFrames,
    lumaSpreadPercent,
    maxDp,
    activePixels,
    quality,
    message,
  };
}
