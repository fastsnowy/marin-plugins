import type { Frame } from "marin";

/** The raw settings object saved by marin (every field is optional). */
export interface GradeSettings {
  brightness?: number | null;
  contrast?: number | null;
  saturation?: number | null;
  gamma?: number | null;
  temperature?: number | null;
  tint?: number | null;
  shadows?: number | null;
  highlights?: number | null;
}

/** Settings after validation and clamping. */
export interface GradeParams {
  brightness: number;
  contrast: number;
  saturation: number;
  /** Percent: 100 is neutral. */
  gamma: number;
  temperature: number;
  tint: number;
  shadows: number;
  highlights: number;
}

interface Channel {
  /** 8-bit input to output table. */
  readonly lut: Uint8Array;
  readonly changed: boolean;
}

export interface PreparedGrade {
  readonly r: Channel;
  readonly g: Channel;
  readonly b: Channel;
  /** Saturation multiplier in 8.8 fixed point: 256 is neutral, 0 is grayscale. */
  readonly saturation: number;
  /** False when every channel table is the identity. */
  readonly changed: boolean;
}

function clamp(n: number, lo: number, hi: number): number {
  return n < lo ? lo : n > hi ? hi : n;
}

function readInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : fallback;
}

/** Reads the saved settings into the clamped values the processor uses. */
export function readGradeSettings(raw: GradeSettings | null | undefined): GradeParams {
  const r = raw ?? {};
  return {
    brightness: clamp(readInt(r.brightness, 0), -100, 100),
    contrast: clamp(readInt(r.contrast, 0), -100, 100),
    saturation: clamp(readInt(r.saturation, 0), -100, 100),
    gamma: clamp(readInt(r.gamma, 100), 50, 200),
    temperature: clamp(readInt(r.temperature, 0), -100, 100),
    tint: clamp(readInt(r.tint, 0), -100, 100),
    shadows: clamp(readInt(r.shadows, 0), -100, 100),
    highlights: clamp(readInt(r.highlights, 0), -100, 100),
  };
}

function buildChannel(params: GradeParams, gain: number): Channel {
  const brightness = (params.brightness / 100) * 128;
  const contrast = 1 + params.contrast / 100;
  const gamma = params.gamma / 100;
  const invGamma = 1 / gamma;
  const shadows = (params.shadows / 100) * 64;
  const highlights = (params.highlights / 100) * 64;

  const lut = new Uint8Array(256);
  let changed = false;
  for (let i = 0; i < 256; i++) {
    let v = (i / 255) * gain * 255;
    v = (v - 128) * contrast + 128 + brightness;

    const t = clamp(v / 255, 0, 1);
    const dark = 1 - t;
    v += shadows * dark * dark + highlights * t * t;
    v = clamp(v, 0, 255);
    v = Math.pow(v / 255, invGamma) * 255;

    const out = clamp(Math.round(v), 0, 255);
    lut[i] = out;
    if (out !== i) changed = true;
  }
  return { lut, changed };
}

/**
 * Precomputes the per-channel tables for these settings. Done when the settings change, so
 * the per-pixel work is only table lookups plus the saturation mix.
 */
export function buildGrade(params: GradeParams): PreparedGrade {
  const temp = params.temperature / 100;
  const tint = params.tint / 100;
  const r = buildChannel(params, (1 + 0.2 * temp) * (1 + 0.08 * tint));
  const g = buildChannel(params, 1 - 0.15 * tint);
  const b = buildChannel(params, (1 - 0.2 * temp) * (1 + 0.08 * tint));
  return {
    r,
    g,
    b,
    saturation: Math.round((1 + params.saturation / 100) * 256),
    changed: r.changed || g.changed || b.changed,
  };
}

/**
 * Applies the prepared grade to a packed `rgb8` frame in place. Returns the same frame.
 * Rec. 709 luma keeps the saturation mix neutral for grays.
 */
export function applyGrade(frame: Frame, grade: PreparedGrade): Frame {
  if (frame.format !== "rgb8" || frame.planes.length === 0) return frame;

  const plane = frame.planes[0];
  const data = plane.data;
  const stride = plane.stride;
  const rowBytes = frame.width * 3;
  const height = frame.height;
  const { r, g, b, saturation } = grade;

  if (!grade.changed && saturation === 256) return frame;

  if (saturation === 256) {
    const lutR = r.lut;
    const lutG = g.lut;
    const lutB = b.lut;
    for (let y = 0; y < height; y++) {
      const start = y * stride;
      const end = start + rowBytes;
      for (let i = start; i < end; i += 3) {
        data[i] = lutR[data[i]];
        data[i + 1] = lutG[data[i + 1]];
        data[i + 2] = lutB[data[i + 2]];
      }
    }
    return frame;
  }

  const lutR = r.lut;
  const lutG = g.lut;
  const lutB = b.lut;
  for (let y = 0; y < height; y++) {
    const start = y * stride;
    const end = start + rowBytes;
    for (let i = start; i < end; i += 3) {
      let red = lutR[data[i]];
      let green = lutG[data[i + 1]];
      let blue = lutB[data[i + 2]];

      const luma = (54 * red + 183 * green + 19 * blue) >> 8;
      red = luma + (((red - luma) * saturation) >> 8);
      green = luma + (((green - luma) * saturation) >> 8);
      blue = luma + (((blue - luma) * saturation) >> 8);

      data[i] = red < 0 ? 0 : red > 255 ? 255 : red;
      data[i + 1] = green < 0 ? 0 : green > 255 ? 255 : green;
      data[i + 2] = blue < 0 ? 0 : blue > 255 ? 255 : blue;
    }
  }
  return frame;
}
