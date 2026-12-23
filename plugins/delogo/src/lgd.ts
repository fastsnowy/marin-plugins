import type { FrameSample } from "@marin/host";

export const LOGO_MAX_DP = 1000;
export const MAX_EFFECTIVE_DP = 999;

const MAGIC_V1 = "<Logo Data File ver 0.1>";
const MAGIC_V2 = "<Logo Data File ver 0.2>";
const FILE_HEADER_LEN = 36;
const NAME_LEN_V1 = 32;
const NAME_LEN_V2 = 256;
const PIXEL_BYTES = 12;

/**
 * AviUtl `.lgd` / `.lgd2` の1ロゴ分のデータ。
 * `pixels` は `width * height * 6` 要素の `Int16Array` で、
 * 各ピクセルは `[dp_y, y, dp_cb, cb, dp_cr, cr]` (YC48 色空間, dp は 0..999)。
 */
export interface LogoData {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  pixels: Int16Array;
}

export function y8ToYc48(y: number): number {
  return (y - 16) * (4096 / 219);
}

export function c8ToYc48(c: number): number {
  return (c - 128) * (4096 / 224);
}

function jsRound(v: number): number {
  const floor = Math.floor(v);
  return v - floor >= 0.5 ? floor + 1 : floor;
}

export function yc48ToY8(yc: number): number {
  const r = jsRound(yc * (219 / 4096) + 16);
  return r < 16 ? 16 : r > 235 ? 235 : r;
}

export function yc48ToC8(yc: number): number {
  const r = jsRound(yc * (224 / 4096) + 128);
  return r < 16 ? 16 : r > 240 ? 240 : r;
}

export function clampI16(v: number): number {
  const r = Math.round(v);
  return r < -32768 ? -32768 : r > 32767 ? 32767 : r;
}

function encodeFixedUtf8(text: string, byteLength: number): Uint8Array {
  const out = new Uint8Array(byteLength);
  const maxContent = byteLength - 1;
  const encoded = new TextEncoder().encode(text);
  if (encoded.length <= maxContent) {
    out.set(encoded, 0);
    return out;
  }
  // UTF-8 マルチバイト境界を壊さない位置で切り詰める
  let end = maxContent;
  while (end > 0 && (encoded[end] & 0xc0) === 0x80) {
    end--;
  }
  out.set(encoded.subarray(0, end), 0);
  return out;
}

function decodeNullTerminatedUtf8(bytes: Uint8Array): string {
  let end = bytes.indexOf(0);
  if (end < 0) end = bytes.length;
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, end));
}

/**
 * `LogoData` を AviUtl `.lgd` (ver 0.1) または `.lgd2` (ver 0.2) バイナリへエンコードする。
 * marin 本体の `delogo` ネイティブフィルタと完全互換のヘッダ構造を出力する。
 */
export function encodeLgd(logo: LogoData, version: 1 | 2 = 1): Uint8Array {
  const width = Math.max(0, Math.trunc(logo.width));
  const height = Math.max(0, Math.trunc(logo.height));
  const expectedValues = width * height * 6;
  if (logo.pixels.length < expectedValues) {
    throw new Error(`pixel array length mismatch: expected ${expectedValues}, got ${logo.pixels.length}`);
  }

  const magic = version === 2 ? MAGIC_V2 : MAGIC_V1;
  const nameLen = version === 2 ? NAME_LEN_V2 : NAME_LEN_V1;
  const totalBytes = FILE_HEADER_LEN + nameLen + 16 + width * height * PIXEL_BYTES;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  for (let i = 0; i < 24; i++) {
    out[i] = magic.charCodeAt(i);
  }
  // bytes 24..32 are zero; bytes 32..36 store logo count in big-endian
  view.setUint32(32, 1, false);

  const nameBytes = encodeFixedUtf8(logo.name, nameLen);
  out.set(nameBytes, FILE_HEADER_LEN);

  const meta = FILE_HEADER_LEN + nameLen;
  view.setInt16(meta + 0, clampI16(logo.x), true);
  view.setInt16(meta + 2, clampI16(logo.y), true);
  // AviUtl LOGO_HEADER stores height before width
  view.setInt16(meta + 4, clampI16(height), true);
  view.setInt16(meta + 6, clampI16(width), true);
  // fi, fo, st, ed = 0 (meta + 8 .. meta + 16)

  let byteOffset = meta + 16;
  for (let i = 0; i < expectedValues; i++) {
    view.setInt16(byteOffset, logo.pixels[i], true);
    byteOffset += 2;
  }

  return out;
}

/**
 * `.lgd` (ver 0.1) / `.lgd2` (ver 0.2) から指定インデックスのロゴを読み取る。
 */
export function decodeLgd(data: Uint8Array, index = 0): LogoData {
  if (data.byteLength < FILE_HEADER_LEN) {
    throw new Error("lgd: file shorter than 36-byte header");
  }
  let magic = "";
  for (let i = 0; i < 24; i++) {
    magic += String.fromCharCode(data[i]);
  }
  for (let i = 24; i < 32; i++) {
    if (data[i] !== 0) {
      throw new Error("lgd: invalid header padding");
    }
  }
  let nameLen: number;
  if (magic === MAGIC_V1) {
    nameLen = NAME_LEN_V1;
  } else if (magic === MAGIC_V2) {
    nameLen = NAME_LEN_V2;
  } else {
    throw new Error("lgd: unrecognized magic header");
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const count = view.getUint32(32, false);
  if (count === 0) {
    throw new Error("lgd: file contains 0 logos");
  }
  if (index < 0 || index >= count) {
    throw new Error(`lgd: logo index ${index} out of range (count ${count})`);
  }

  let offset = FILE_HEADER_LEN;
  for (let idx = 0; idx <= index; idx++) {
    const meta = offset + nameLen;
    const headerEnd = meta + 16;
    if (headerEnd > data.byteLength) {
      throw new Error(`lgd: truncated header at logo ${idx}`);
    }
    const x = view.getInt16(meta + 0, true);
    const y = view.getInt16(meta + 2, true);
    const height = view.getInt16(meta + 4, true);
    const width = view.getInt16(meta + 6, true);
    if (width < 0 || height < 0) {
      throw new Error(`lgd: negative dimensions (${width}x${height})`);
    }
    const pixelBytes = width * height * PIXEL_BYTES;
    const pixelsEnd = headerEnd + pixelBytes;
    if (pixelsEnd > data.byteLength) {
      throw new Error(`lgd: truncated pixel data at logo ${idx}`);
    }
    if (idx === index) {
      const name = decodeNullTerminatedUtf8(data.subarray(offset, meta));
      const countValues = width * height * 6;
      const pixels = new Int16Array(countValues);
      let p = headerEnd;
      for (let k = 0; k < countValues; k++) {
        pixels[k] = view.getInt16(p, true);
        p += 2;
      }
      return { name, x, y, width, height, pixels };
    }
    offset = pixelsEnd;
  }

  throw new Error("lgd: failed to read logo");
}

function unblend(out: number, logoVal: number, dp: number): number {
  return (out * LOGO_MAX_DP - logoVal * dp) / (LOGO_MAX_DP - dp);
}

/**
 * サンプル領域フレーム (`regionOriginX`, `regionOriginY` 起点の yuv420p) に対して
 * marin の `delogo` フィルタと同一の演算を適用した確認用コピーを返す。
 */
export function applyDelogoToSample(
  sample: FrameSample,
  regionOriginX: number,
  regionOriginY: number,
  logo: LogoData,
  strengthPercent = 100,
  offsetX = 0,
  offsetY = 0,
): FrameSample {
  const outData = new Uint8Array(sample.data);
  const strength = Math.max(0, Math.min(100, Math.trunc(strengthPercent))) / 100;
  if (strength <= 0 || logo.width <= 0 || logo.height <= 0) {
    return { ...sample, data: outData };
  }

  const w = sample.width;
  const h = sample.height;
  const yLen = w * h;
  const cw = w >> 1;
  const ch = h >> 1;
  const uvLen = cw * ch;

  // サンプル領域内のローカル座標におけるロゴ左上位置
  const ox = logo.x + Math.trunc(offsetX) - regionOriginX;
  const oy = logo.y + Math.trunc(offsetY) - regionOriginY;
  const lw = logo.width;
  const lh = logo.height;

  const rowStart = Math.max(0, oy);
  const rowEnd = Math.min(h, Math.max(0, oy + lh));
  const colStart = Math.max(0, ox);
  const colEnd = Math.min(w, Math.max(0, ox + lw));

  for (let fy = rowStart; fy < rowEnd; fy++) {
    const frameRow = fy * w;
    const logoRow = (fy - oy) * lw;
    for (let fx = colStart; fx < colEnd; fx++) {
      const base = (logoRow + (fx - ox)) * 6;
      const dp = Math.min(MAX_EFFECTIVE_DP, logo.pixels[base] * strength);
      if (dp > 0) {
        const at = frameRow + fx;
        outData[at] = yc48ToY8(unblend(y8ToYc48(outData[at]), logo.pixels[base + 1], dp));
      }
    }
  }

  const cRowStart = Math.max(0, oy) >> 1;
  const cRowEnd = Math.min(ch, (Math.min(h, Math.max(0, oy + lh)) + 1) >> 1);
  const cColStart = Math.max(0, ox) >> 1;
  const cColEnd = Math.min(cw, (Math.min(w, Math.max(0, ox + lw)) + 1) >> 1);

  for (let cy = cRowStart; cy < cRowEnd; cy++) {
    const cRow = cy * cw;
    for (let cx = cColStart; cx < cColEnd; cx++) {
      let dpCb = 0;
      let cbWeighted = 0;
      let dpCr = 0;
      let crWeighted = 0;
      for (let dy = 0; dy < 2; dy++) {
        const ly = cy * 2 + dy - oy;
        if (ly < 0 || ly >= lh) continue;
        for (let dx = 0; dx < 2; dx++) {
          const lx = cx * 2 + dx - ox;
          if (lx < 0 || lx >= lw) continue;
          const base = (ly * lw + lx) * 6;
          const pCbDp = logo.pixels[base + 2];
          if (pCbDp > 0) {
            dpCb += pCbDp;
            cbWeighted += pCbDp * logo.pixels[base + 3];
          }
          const pCrDp = logo.pixels[base + 4];
          if (pCrDp > 0) {
            dpCr += pCrDp;
            crWeighted += pCrDp * logo.pixels[base + 5];
          }
        }
      }
      const uAt = yLen + cRow + cx;
      const vAt = yLen + uvLen + cRow + cx;
      if (dpCb > 0) {
        const avg = cbWeighted / dpCb;
        const dp = Math.min(MAX_EFFECTIVE_DP, dpCb * 0.25 * strength);
        outData[uAt] = yc48ToC8(unblend(c8ToYc48(outData[uAt]), avg, dp));
      }
      if (dpCr > 0) {
        const avg = crWeighted / dpCr;
        const dp = Math.min(MAX_EFFECTIVE_DP, dpCr * 0.25 * strength);
        outData[vAt] = yc48ToC8(unblend(c8ToYc48(outData[vAt]), avg, dp));
      }
    }
  }

  return { ...sample, data: outData };
}
