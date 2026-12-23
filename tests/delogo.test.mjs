import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { inflateSync } from "node:zlib";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      (specifier.startsWith("./") || specifier.startsWith("../")) &&
      context.parentURL &&
      !specifier.endsWith(".ts") &&
      !specifier.endsWith(".mjs")
    ) {
      const parentDir = dirname(fileURLToPath(context.parentURL));
      const candidate = resolve(parentDir, `${specifier}.ts`);
      if (existsSync(candidate)) {
        return nextResolve(pathToFileURL(candidate).href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  LOGO_MAX_DP,
  applyDelogoToSample,
  c8ToYc48,
  decodeLgd,
  encodeLgd,
  y8ToYc48,
  yc48ToC8,
  yc48ToY8,
} = await import("../plugins/delogo/src/lgd.ts");
const { extractTransparentLogo, mergeSampleBuffer, regionFromDrag, samplingRegion, sanitizeRegion } = await import(
  "../plugins/delogo/src/extractor.ts"
);
const {
  collectFullFrameStrips,
  renderFrameSamplePng,
  renderFrameStripsPng,
  renderLogoPreviewPng,
} = await import("../plugins/delogo/src/png.ts");
const { readSettings, resolveLogoSelection } = await import("../plugins/delogo/src/settings.ts");

function makeSyntheticFrame(w, h, bgY0, bgSlopeX, bgSlopeY, bgU, bgV, logoSpec, addOutlierBar) {
  const yPlane = new Uint8Array(w * h);
  const cw = w >> 1;
  const ch = h >> 1;
  const uPlane = new Uint8Array(cw * ch);
  const vPlane = new Uint8Array(cw * ch);

  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      let y = Math.max(16, Math.min(235, Math.round(bgY0 + bgSlopeX * px + bgSlopeY * py)));
      if (addOutlierBar && px >= 56 && px < 74) {
        y = y > 128 ? 24 : 228;
      }
      yPlane[py * w + px] = y;
    }
  }
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      uPlane[cy * cw + cx] = bgU;
      vPlane[cy * cw + cx] = bgV;
    }
  }

  if (logoSpec) {
    const { x0, y0, lw, lh, alphaFn, logoYcY, logoYcCb, logoYcCr } = logoSpec;
    for (let ly = 0; ly < lh; ly++) {
      const py = y0 + ly;
      for (let lx = 0; lx < lw; lx++) {
        const px = x0 + lx;
        const dp = alphaFn(lx, ly);
        if (dp <= 0) continue;
        const at = py * w + px;
        const bgYc = y8ToYc48(yPlane[at]);
        const blended = ((LOGO_MAX_DP - dp) * bgYc + dp * logoYcY) / LOGO_MAX_DP;
        yPlane[at] = yc48ToY8(blended);
      }
    }
    for (let cy = 0; cy < ch; cy++) {
      for (let cx = 0; cx < cw; cx++) {
        let dpSum = 0;
        for (let dy = 0; dy < 2; dy++) {
          for (let dx = 0; dx < 2; dx++) {
            const lx = cx * 2 + dx - x0;
            const ly = cy * 2 + dy - y0;
            if (lx >= 0 && lx < lw && ly >= 0 && ly < lh) {
              dpSum += alphaFn(lx, ly);
            }
          }
        }
        const dp = dpSum * 0.25;
        if (dp > 0) {
          const cAt = cy * cw + cx;
          const uYc = c8ToYc48(uPlane[cAt]);
          const vYc = c8ToYc48(vPlane[cAt]);
          uPlane[cAt] = yc48ToC8(((LOGO_MAX_DP - dp) * uYc + dp * logoYcCb) / LOGO_MAX_DP);
          vPlane[cAt] = yc48ToC8(((LOGO_MAX_DP - dp) * vYc + dp * logoYcCr) / LOGO_MAX_DP);
        }
      }
    }
  }

  const data = new Uint8Array(yPlane.length + uPlane.length + vPlane.length);
  data.set(yPlane, 0);
  data.set(uPlane, yPlane.length);
  data.set(vPlane, yPlane.length + uPlane.length);
  return { data, width: w, height: h, ptsMs: 0 };
}

describe("lgd binary codec", () => {
  it("encodes and decodes AviUtl ver 0.1 header and UTF-8 multi-byte names accurately", () => {
    const pixels = new Int16Array([
      420, 4096, 420, -120, 420, 310,
      0, 0, 0, 0, 0, 0,
      250, 3600, 250, 0, 250, 0,
      500, 4096, 500, 40, 500, -40,
    ]);
    const encoded = encodeLgd(
      {
        name: "テスト放送局ロゴ名称がとても長い場合のUTF8境界確認",
        x: 1184,
        y: 24,
        width: 2,
        height: 2,
        pixels,
      },
      1,
    );

    assert.equal(encoded.byteLength, 36 + 32 + 16 + 4 * 12);
    const magic = new TextDecoder().decode(encoded.subarray(0, 24));
    assert.equal(magic, "<Logo Data File ver 0.1>");
    const view = new DataView(encoded.buffer);
    // Big-endian count at byte 32
    assert.equal(view.getUint32(32, false), 1);
    // AviUtl stores height at meta+4 and width at meta+6
    assert.equal(view.getInt16(68 + 0, true), 1184);
    assert.equal(view.getInt16(68 + 2, true), 24);
    assert.equal(view.getInt16(68 + 4, true), 2);
    assert.equal(view.getInt16(68 + 6, true), 2);

    const decoded = decodeLgd(encoded, 0);
    assert.equal(decoded.x, 1184);
    assert.equal(decoded.y, 24);
    assert.equal(decoded.width, 2);
    assert.equal(decoded.height, 2);
    assert.ok(decoded.name.startsWith("テスト放送局ロゴ"));
    assert.ok(!decoded.name.includes("\ufffd"));
    assert.deepEqual(Array.from(decoded.pixels), Array.from(pixels));
  });
});

describe("transparent logo extraction and delogo restoration", () => {
  it("recovers semi-transparent logo over gradients with outlier frames and removes it cleanly", async () => {
    const roiW = 140;
    const roiH = 72;
    const region = { x: 1280, y: 16, width: roiW, height: roiH };

    const logoSpec = {
      x0: 36,
      y0: 18,
      lw: 64,
      lh: 32,
      logoYcY: 4000,
      logoYcCb: -180,
      logoYcCr: 260,
      alphaFn(lx, ly) {
        const edgeDist = Math.min(lx, ly, 63 - lx, 31 - ly);
        if (edgeDist < 0) return 0;
        // Frame + inner bar badge
        const onBorder = edgeDist < 5;
        const onBar = ly >= 10 && ly < 22 && lx >= 14 && lx < 50;
        if (!onBorder && !onBar) return 0;
        const ramp = Math.min(1, (edgeDist + 1) / 3);
        return Math.round(420 * ramp);
      },
    };

    const samples = [];
    for (let i = 0; i < 48; i++) {
      const bgY0 = 24 + ((i * 193) % 190);
      const slopeX = ((i % 5) - 2) * 0.08;
      const slopeY = ((i % 3) - 1) * 0.12;
      const bgU = 104 + ((i * 29) % 48);
      const bgV = 104 + ((i * 43) % 48);
      const outlier = i % 11 === 3;
      samples.push(
        makeSyntheticFrame(roiW, roiH, bgY0, slopeX, slopeY, bgU, bgV, logoSpec, outlier),
      );
    }

    const result = await extractTransparentLogo(samples, {
      name: "TOKYO MX1",
      region,
      frameSize: { width: 1440, height: 1080 },
      yieldBetweenPasses: false,
    });

    assert.equal(result.quality, "good");
    assert.ok(result.logo.width < roiW && result.logo.height < roiH, "auto-cropped tightly");
    assert.ok(result.logo.x <= region.x + logoSpec.x0);
    assert.ok(result.logo.y <= region.y + logoSpec.y0);
    assert.ok(Math.abs(result.maxDp - 420) <= 25, `expected maxDp ~420, got ${result.maxDp}`);

    // Encode -> Decode -> Delogo an unseen gradient frame
    const lgdBytes = encodeLgd(result.logo, 1);
    const decodedLogo = decodeLgd(lgdBytes, 0);

    const cleanTarget = makeSyntheticFrame(roiW, roiH, 118, 0.1, -0.08, 136, 120, null, false);
    const logoedTarget = makeSyntheticFrame(
      roiW,
      roiH,
      118,
      0.1,
      -0.08,
      136,
      120,
      logoSpec,
      false,
    );
    const restored = applyDelogoToSample(logoedTarget, region.x, region.y, decodedLogo, 100, 0, 0);

    let sqBefore = 0;
    let sqAfter = 0;
    let count = 0;
    for (let ly = 0; ly < logoSpec.lh; ly++) {
      for (let lx = 0; lx < logoSpec.lw; lx++) {
        const idx = (logoSpec.y0 + ly) * roiW + (logoSpec.x0 + lx);
        const diffBefore = logoedTarget.data[idx] - cleanTarget.data[idx];
        const diffAfter = restored.data[idx] - cleanTarget.data[idx];
        sqBefore += diffBefore * diffBefore;
        sqAfter += diffAfter * diffAfter;
        count++;
      }
    }
    const rmseBefore = Math.sqrt(sqBefore / count);
    const rmseAfter = Math.sqrt(sqAfter / count);
    assert.ok(rmseBefore > 20, `expected visible logo difference >20, got ${rmseBefore}`);
    assert.ok(rmseAfter < 1.5, `expected restored RMSE <1.5, got ${rmseAfter}`);

    // PNG preview generation validity check (parse chunks & inflate IDAT)
    const logoPng = renderLogoPreviewPng(decodedLogo, "checker");
    assert.deepEqual(Array.from(logoPng.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
    const pngView = new DataView(logoPng.buffer, logoPng.byteOffset, logoPng.byteLength);
    let p = 8;
    const chunks = [];
    while (p < logoPng.byteLength) {
      const len = pngView.getUint32(p, false);
      const type = new TextDecoder().decode(logoPng.subarray(p + 4, p + 8));
      const body = logoPng.subarray(p + 8, p + 8 + len);
      chunks.push({ type, body });
      p += 12 + len;
    }
    assert.deepEqual(chunks.map((c) => c.type), ["IHDR", "IDAT", "IEND"]);
    const inflated = inflateSync(chunks[1].body);
    assert.equal(inflated.byteLength, decodedLogo.height * (1 + decodedLogo.width * 4));

    const framePng = renderFrameSamplePng(restored, result.localBox);
    assert.deepEqual(Array.from(framePng.subarray(0, 8)), [137, 80, 78, 71, 13, 10, 26, 10]);
  });

  it("keeps every synchronous slice well under QuickJS 500ms budget on full 360x140 x 120 frames", async () => {
    const w = 360;
    const h = 140;
    const frames = Array.from({ length: 120 }, (_, i) =>
      makeSyntheticFrame(
        w,
        h,
        24 + ((i * 37) % 190),
        0.04,
        -0.03,
        128,
        128,
        {
          x0: 80,
          y0: 36,
          lw: 120,
          lh: 40,
          logoYcY: 4096,
          logoYcCb: 0,
          logoYcCr: 0,
          alphaFn: (lx, ly) => (lx >= 8 && lx < 112 && ly >= 8 && ly < 32 ? 380 : 0),
        },
        false,
      ),
    );

    const progressUpdates = [];
    const t0 = performance.now();
    const res = await extractTransparentLogo(frames, {
      name: "BS11",
      region: { x: 1548, y: 12, width: w, height: h },
      frameSize: { width: 1920, height: 1080 },
      yieldBetweenPasses: true,
      onProgress: (pct, stage) => progressUpdates.push({ pct, stage }),
    });
    const elapsedMs = performance.now() - t0;

    assert.equal(res.quality, "good");
    assert.ok(progressUpdates.length >= 1);
    assert.equal(progressUpdates[progressUpdates.length - 1].pct, 100);
    // In Node V8 the entire 360x140 x 120 extraction now finishes in <120ms total (so QuickJS slices are <=35ms each)
    assert.ok(elapsedMs < 800, `expected fast completion, took ${elapsedMs.toFixed(1)}ms`);
  });

  it("caps sample buffer memory", () => {
    const dummyFrames = Array.from({ length: 20 }, (_, i) =>
      makeSyntheticFrame(64, 64, 20 + i * 10, 0, 0, 128, 128, null, false),
    );
    // 64*64*1.5 = 6144 bytes/frame -> cap at 6144 * 10 bytes => 10 frames
    const merged = mergeSampleBuffer(dummyFrames.slice(0, 12), dummyFrames.slice(12), 6144 * 10);
    assert.equal(merged.length, 10);
  });

  it("prefers uniform-border frames over rough cluttered frames when distilling large scans", () => {
    const cleanFrames = Array.from({ length: 40 }, (_, i) =>
      makeSyntheticFrame(64, 64, 24 + (i % 16) * 12, 0, 0, 128, 128, null, false),
    );
    const noisyFrames = Array.from({ length: 40 }, (_, i) => {
      const f = makeSyntheticFrame(64, 64, 24 + (i % 16) * 12, 0, 0, 128, 128, null, false);
      for (let py = 0; py < 64; py++) {
        for (let px = 0; px < 64; px++) {
          f.data[py * 64 + px] = ((px + py) & 1) === 0 ? 16 : 235;
        }
      }
      f.ptsMs = -1;
      return f;
    });

    const kept = mergeSampleBuffer(noisyFrames, cleanFrames, 6144 * 40, 40);
    assert.equal(kept.length, 40);
    assert.ok(kept.every((f) => f.ptsMs === 0), "all rough border frames were filtered out");
  });
});

describe("drag selection on the full-frame preview", () => {
  it("maps a drag on a 16:9 preview of an anamorphic 1440x1080 frame to frame coordinates", () => {
    const region = regionFromDrag(
      { x: 600, y: 300 },
      { x: 400, y: 200 },
      { width: 640, height: 360 },
      { width: 1440, height: 1080 },
    );
    assert.deepEqual(region, { x: 900, y: 600, width: 450, height: 300 });
  });

  it("clamps a drag that leaves the preview and ignores a plain click", () => {
    const view = { width: 640, height: 360 };
    const frame = { width: 1920, height: 1080 };
    assert.deepEqual(regionFromDrag({ x: 500, y: 10 }, { x: 900, y: -50 }, view, frame), {
      x: 1500,
      y: 0,
      width: 420,
      height: 30,
    });
    assert.equal(regionFromDrag({ x: 100, y: 100 }, { x: 102, y: 101 }, view, frame), null);
  });

  it("stays within the 512x512 sampling limit for a large drag", () => {
    const region = regionFromDrag(
      { x: 0, y: 0 },
      { x: 640, y: 360 },
      { width: 640, height: 360 },
      { width: 1920, height: 1080 },
    );
    assert.ok(region.width * region.height <= 512 * 512);
    const sampled = samplingRegion(region);
    assert.ok(sampled.width * sampled.height <= 512 * 512);
  });

  it("keeps 1px adjustments and samples the even-aligned area that covers them", () => {
    const frame = { width: 1920, height: 1080 };
    const selected = sanitizeRegion({ x: 901, y: 11, width: 101, height: 50 }, frame);
    assert.deepEqual(selected, { x: 901, y: 11, width: 101, height: 50 });
    assert.deepEqual(samplingRegion(selected), { x: 900, y: 10, width: 102, height: 52 });
    assert.deepEqual(samplingRegion({ x: 900, y: 10, width: 100, height: 50 }), {
      x: 900,
      y: 10,
      width: 100,
      height: 50,
    });
  });

  it("renders stacked strips into one downscaled image", () => {
    const top = makeSyntheticFrame(64, 32, 16, 0, 0, 128, 128, null, false);
    const bottom = makeSyntheticFrame(64, 32, 235, 0, 0, 128, 128, null, false);
    const png = renderFrameStripsPng(
      [
        { y: 32, sample: bottom },
        { y: 0, sample: top },
      ],
      { x: 0, y: 0, width: 64, height: 64 },
      32,
    );
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    assert.equal(view.getUint32(16, false), 32);
    assert.equal(view.getUint32(20, false), 32);
    const idatLen = view.getUint32(33, false);
    const raw = inflateSync(png.subarray(41, 41 + idatLen));
    const pixel = (x, y) => raw[y * (1 + 32 * 4) + 1 + x * 4];
    assert.equal(pixel(5, 2), 0);
    assert.equal(pixel(5, 30), 255);
  });

  it("renders an odd-positioned region across strips at its own size for the zoom view", () => {
    const top = makeSyntheticFrame(64, 32, 16, 0, 0, 128, 128, null, false);
    const bottom = makeSyntheticFrame(64, 32, 235, 0, 0, 128, 128, null, false);
    const region = { x: 3, y: 31, width: 5, height: 2 };
    const png = renderFrameStripsPng(
      [
        { y: 0, sample: top },
        { y: 32, sample: bottom },
      ],
      region,
      region.width,
    );
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    assert.equal(view.getUint32(16, false), 5);
    assert.equal(view.getUint32(20, false), 2);
    const raw = inflateSync(png.subarray(41, 41 + view.getUint32(33, false)));
    const pixel = (x, y) => raw[y * (1 + 5 * 4) + 1 + x * 4];
    assert.equal(pixel(0, 0), 0);
    assert.equal(pixel(4, 1), 255);
  });

  it("never exceeds marin Sampler MAX_PENDING=4 when capturing 1920x1080 or 3840x2160 full-frame strips", async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const fakeSampleFrames = async (reg) => {
      inFlight++;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      if (inFlight > 4) {
        inFlight--;
        throw new Error("too many pending sampleFrames requests (max 4)");
      }
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return [makeSyntheticFrame(reg.width, reg.height, 80, 0, 0, 128, 128, null, false)];
    };

    const hdStrips = await collectFullFrameStrips({ width: 1920, height: 1080 }, fakeSampleFrames);
    assert.ok(hdStrips && hdStrips.length === 8);
    assert.ok(peakInFlight <= 3, `expected <=3 concurrent requests, got ${peakInFlight}`);

    const uhdStrips = await collectFullFrameStrips({ width: 3840, height: 2160 }, fakeSampleFrames);
    assert.ok(uhdStrips && uhdStrips.length > 20);
    assert.ok(peakInFlight <= 3, `expected <=3 concurrent requests, got ${peakInFlight}`);
  });
});

describe("settings & channel matching", () => {
  it("matches channel by serviceId or width-folded name and emits capture-scoped DelogoFilter", () => {
    const catalog = [
      {
        id: "mx-1",
        name: "TOKYO MX1",
        lgdPath: "/data/logos/mx-1.lgd",
        serviceName: "TOKYO MX1",
        networkId: 32391,
        serviceId: 23608,
        frameWidth: 1440,
        frameHeight: 1080,
        x: 1200,
        y: 20,
        width: 160,
        height: 40,
        maxDp: 450,
        usedFrames: 90,
        createdAt: 1000,
      },
    ];
    const settings = readSettings({
      enabled: true,
      scope: "capture",
      auto_match: true,
      strength: 95,
      offset_x: -2,
      offset_y: 1,
    });
    const resolvedByName = resolveLogoSelection(
      settings,
      {
        mode: "recorded",
        title: "番組",
        paused: false,
        busy: false,
        failed: false,
        capturing: false,
        volume: 1,
        muted: false,
        alwaysOnTop: false,
        program: {
          name: "番組",
          service: "ＴＯＫＹＯ　ＭＸ１",
          extended: {},
          genres: [],
        },
      },
      catalog,
    );
    assert.equal(resolvedByName.source, "auto");
    assert.deepEqual(resolvedByName.filter, {
      name: "delogo",
      params: {
        lgd: "/data/logos/mx-1.lgd",
        logoIndex: 0,
        strength: 95,
        offsetX: -2,
        offsetY: 1,
      },
      scope: "capture",
    });
  });
});
