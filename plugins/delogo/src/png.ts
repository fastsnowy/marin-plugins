import type { FrameSample } from "@marin/host";
import { LOGO_MAX_DP, yc48ToC8, yc48ToY8, type LogoData } from "./lgd";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const buf of parts) {
    for (let i = 0; i < buf.length; i++) {
      c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  let i = 0;
  const len = data.length;
  while (i < len) {
    const end = Math.min(len, i + 5552);
    while (i < end) {
      a += data[i++];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function zlibStore(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  let offset = 0;
  for (let b = 0; b < blockCount; b++) {
    const isLast = b === blockCount - 1;
    const len = Math.min(maxBlock, raw.length - offset);
    const nlen = (~len) & 0xffff;
    out[pos++] = isLast ? 0x01 : 0x00;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(raw.subarray(offset, offset + len), pos);
      pos += len;
      offset += len;
    }
  }
  const sum = adler32(raw);
  const view = new DataView(out.buffer);
  view.setUint32(pos, sum, false);
  return out;
}

function makeChunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, body.length, false);
  const typeBytes = new Uint8Array(4);
  for (let i = 0; i < 4; i++) {
    typeBytes[i] = type.charCodeAt(i);
    out[4 + i] = typeBytes[i];
  }
  out.set(body, 8);
  view.setUint32(8 + body.length, crc32([typeBytes, body]), false);
  return out;
}

/**
 * RGBA バッファ (`width * height * 4`) から PNG バイト列を生成する。
 * QuickJS 上で外部依存なくプレビュー用の Blob URL を作るために非圧縮 DEFLATE を用いる。
 */
export function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const w = Math.max(1, Math.trunc(width));
  const h = Math.max(1, Math.trunc(height));
  const stride = w * 4;
  const raw = new Uint8Array(h * (1 + stride));
  for (let y = 0; y < h; y++) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // Filter type 0 (None)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, w, false);
  ihdrView.setUint32(4, h, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const cIhdr = makeChunk("IHDR", ihdr);
  const cIdat = makeChunk("IDAT", zlibStore(raw));
  const cIend = makeChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length);
  let p = 0;
  out.set(sig, p);
  p += sig.length;
  out.set(cIhdr, p);
  p += cIhdr.length;
  out.set(cIdat, p);
  p += cIdat.length;
  out.set(cIend, p);
  return out;
}

function clampByte(v: number): number {
  const r = Math.round(v);
  return r < 0 ? 0 : r > 255 ? 255 : r;
}

function writeYuvLimitedToRgba(
  rgba: Uint8Array,
  dst: number,
  y: number,
  u: number,
  v: number,
): void {
  // Rec. 709 limited-range YUV -> sRGB (タプル配列割り当てを避け直接書き込む)
  const yn = (y - 16) * (255 / 219);
  const cb = u - 128;
  const cr = v - 128;
  rgba[dst] = clampByte(yn + 1.792741 * cr);
  rgba[dst + 1] = clampByte(yn - 0.213249 * cb - 0.532909 * cr);
  rgba[dst + 2] = clampByte(yn + 2.112402 * cb);
  rgba[dst + 3] = 255;
}

export interface HighlightRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * `FrameSample` (yuv420p) をプレビュー表示用の PNG バイト列に変換する。
 * `highlight` が指定された場合は抽出ロゴ境界の枠線を描画する。
 */
export function renderFrameSamplePng(sample: FrameSample, highlight?: HighlightRect | null): Uint8Array {
  const w = sample.width;
  const h = sample.height;
  const yLen = w * h;
  const cw = w >> 1;
  const uvLen = cw * (h >> 1);
  const rgba = new Uint8Array(w * h * 4);

  for (let py = 0; py < h; py++) {
    const yRow = py * w;
    const cRow = (py >> 1) * cw;
    for (let px = 0; px < w; px++) {
      const y = sample.data[yRow + px];
      const u = sample.data[yLen + cRow + (px >> 1)];
      const v = sample.data[yLen + uvLen + cRow + (px >> 1)];
      writeYuvLimitedToRgba(rgba, (yRow + px) * 4, y, u, v);
    }
  }

  if (highlight && highlight.width > 0 && highlight.height > 0) {
    const x0 = Math.max(0, Math.min(w - 1, Math.trunc(highlight.x)));
    const y0 = Math.max(0, Math.min(h - 1, Math.trunc(highlight.y)));
    const x1 = Math.max(0, Math.min(w - 1, Math.trunc(highlight.x + highlight.width - 1)));
    const y1 = Math.max(0, Math.min(h - 1, Math.trunc(highlight.y + highlight.height - 1)));
    const paint = (px: number, py: number) => {
      const dst = (py * w + px) * 4;
      rgba[dst] = 56;
      rgba[dst + 1] = 189;
      rgba[dst + 2] = 248;
      rgba[dst + 3] = 255;
    };
    for (let px = x0; px <= x1; px++) {
      paint(px, y0);
      paint(px, y1);
    }
    for (let py = y0; py <= y1; py++) {
      paint(x0, py);
      paint(x1, py);
    }
  }

  return encodeRgbaPng(w, h, rgba);
}

/** フレーム全幅の横帯。`y` はフレーム内の上端。 */
export interface FrameStrip {
  y: number;
  sample: FrameSample;
}

/**
 * marin 本体の `Sampler` は同時に最大 4 リクエスト (`MAX_PENDING = 4`) まで受け付けるため、
 * 同時発行数を最大 3 に制限して横帯を順番に取得する。
 */
export const MAX_CONCURRENT_STRIP_REQUESTS = 3;
const STRIP_MAX_REGION_PIXELS = 512 * 512;

export async function collectFullFrameStrips(
  size: { width: number; height: number },
  sampleFn: (
    region: { x: number; y: number; width: number; height: number },
    options: { count: number; timeoutMs: number },
  ) => Promise<FrameSample[]>,
  timeoutMs = 1500,
): Promise<FrameStrip[] | null> {
  const stripHeight = Math.max(2, Math.trunc(STRIP_MAX_REGION_PIXELS / size.width) & ~1);
  const tops: number[] = [];
  for (let y = 0; y < size.height; y += stripHeight) tops.push(y);

  const strips: FrameStrip[] = [];
  for (let i = 0; i < tops.length; i += MAX_CONCURRENT_STRIP_REQUESTS) {
    const batchTops = tops.slice(i, i + MAX_CONCURRENT_STRIP_REQUESTS);
    const batchResults = await Promise.all(
      batchTops.map((y) =>
        sampleFn(
          { x: 0, y, width: size.width, height: Math.min(stripHeight, size.height - y) },
          { count: 1, timeoutMs },
        ),
      ),
    );
    for (let j = 0; j < batchResults.length; j++) {
      if (batchResults[j].length === 0) return null;
      strips.push({ y: batchTops[j], sample: batchResults[j][0] });
    }
  }
  return strips;
}

/**
 * フレームを上から覆う横帯のうち `region` の範囲を、幅 `outWidth` に拡縮した PNG にする。
 */
export function renderFrameStripsPng(
  strips: FrameStrip[],
  region: { x: number; y: number; width: number; height: number },
  outWidth: number,
): Uint8Array {
  const outW = Math.max(1, Math.round(outWidth));
  const outH = Math.max(1, Math.round((region.height * outW) / region.width));
  const rgba = new Uint8Array(outW * outH * 4);
  const sorted = [...strips].sort((a, b) => a.y - b.y);
  let si = 0;

  for (let oy = 0; oy < outH; oy++) {
    const fy = region.y + Math.floor((oy * region.height) / outH);
    while (si < sorted.length - 1 && fy >= sorted[si].y + sorted[si].sample.height) si++;
    const { y: top, sample } = sorted[si];
    const ly = fy - top;
    if (ly < 0 || ly >= sample.height) continue;
    const w = sample.width;
    const yLen = w * sample.height;
    const cw = w >> 1;
    const uvLen = cw * (sample.height >> 1);
    const yRow = ly * w;
    const cRow = (ly >> 1) * cw;
    for (let ox = 0; ox < outW; ox++) {
      const px = Math.min(w - 1, region.x + Math.floor((ox * region.width) / outW));
      writeYuvLimitedToRgba(
        rgba,
        (oy * outW + ox) * 4,
        sample.data[yRow + px],
        sample.data[yLen + cRow + (px >> 1)],
        sample.data[yLen + uvLen + cRow + (px >> 1)],
      );
    }
  }

  return encodeRgbaPng(outW, outH, rgba);
}

/**
 * 抽出した `LogoData` をチェッカーボードまたは単色背景上に合成した PNG バイト列を返す。
 */
export function renderLogoPreviewPng(
  logo: LogoData,
  backdrop: "checker" | "dark" | "light" = "checker",
): Uint8Array {
  const w = Math.max(1, logo.width);
  const h = Math.max(1, logo.height);
  const rgba = new Uint8Array(w * h * 4);

  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      let bg: number;
      if (backdrop === "dark") {
        bg = 24;
      } else if (backdrop === "light") {
        bg = 232;
      } else {
        const cell = ((px >> 3) + (py >> 3)) & 1;
        bg = cell === 0 ? 34 : 58;
      }

      const idx = py * w + px;
      const base = idx * 6;
      const dpY = Math.max(0, Math.min(LOGO_MAX_DP, logo.pixels[base]));
      const alpha = dpY / LOGO_MAX_DP;

      const dst = idx * 4;
      if (alpha <= 0) {
        rgba[dst] = bg;
        rgba[dst + 1] = bg;
        rgba[dst + 2] = bg;
        rgba[dst + 3] = 255;
        continue;
      }

      const y8 = yc48ToY8(logo.pixels[base + 1]);
      const u8 = logo.pixels[base + 2] > 0 ? yc48ToC8(logo.pixels[base + 3]) : 128;
      const v8 = logo.pixels[base + 4] > 0 ? yc48ToC8(logo.pixels[base + 5]) : 128;
      const yn = (y8 - 16) * (255 / 219);
      const cb = u8 - 128;
      const cr = v8 - 128;
      const lr = clampByte(yn + 1.792741 * cr);
      const lg = clampByte(yn - 0.213249 * cb - 0.532909 * cr);
      const lb = clampByte(yn + 2.112402 * cb);

      rgba[dst] = clampByte(bg * (1 - alpha) + lr * alpha);
      rgba[dst + 1] = clampByte(bg * (1 - alpha) + lg * alpha);
      rgba[dst + 2] = clampByte(bg * (1 - alpha) + lb * alpha);
      rgba[dst + 3] = 255;
    }
  }

  return encodeRgbaPng(w, h, rgba);
}
