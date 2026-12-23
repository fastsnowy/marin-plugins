import { cleanup, Image, PanResponder, Scroll, signal, Text, View } from "nsh";
import { Input, Switch } from "nsh/base";
import { Marin, type FrameSample, type Region } from "@marin/host";
import {
  extractTransparentLogo,
  mergeSampleBuffer,
  regionFromDrag,
  samplingRegion,
  sanitizeRegion,
  yieldTurn,
  type ExtractionResult,
} from "./extractor";
import { applyDelogoToSample } from "./lgd";
import {
  renderFrameSamplePng,
  renderFrameStripsPng,
  renderLogoPreviewPng,
  type FrameStrip,
} from "./png";
import { channelFromState, channelKey } from "./settings";
import { detectDecodedFrameSize, sampleFullFrame, saveExtractedLogo } from "./store";

export interface ExtractStudioProps {
  mode: "window" | "panel";
}

function bytesToBlobUrl(pngBytes: Uint8Array, prevUrl: string | null): string {
  const copy = new Uint8Array(pngBytes.byteLength);
  copy.set(pngBytes);
  const next = URL.createObjectURL(new Blob([copy], { type: "image/png" }));
  if (prevUrl) URL.revokeObjectURL(prevUrl);
  return next;
}

/** 表示上の横 1px あたりのデコード画素の横幅。1440×1080 は 16:9 で表示される。 */
function pixelAspect(size: { width: number; height: number }): number {
  return size.width === 1440 && size.height === 1080 ? 4 / 3 : 1;
}

export function ExtractStudio(props: ExtractStudioProps) {
  const playerState = signal(Marin.state());
  const frameSize = signal<{ width: number; height: number } | null>(null);
  const region = signal<Region | null>(null);

  const sampleCountOption = signal<number>(600);
  const sampleIntervalMs = signal<number>(50);
  const monoLogo = signal<boolean>(false);

  const sampleBuffer = signal<FrameSample[]>([]);
  const totalScannedFrames = signal<number>(0);
  const busy = signal<boolean>(false);
  const samplingActive = signal<boolean>(false);
  const statusText = signal<string>("「映像を取得」を押し、表示された映像上でロゴの範囲をドラッグしてください。");

  const samplingStopMode = signal<"none" | "cancel" | "finish-early">("none");

  const regionPreviewUrl = signal<string | null>(null);
  const framePreviewUrl = signal<string | null>(null);
  const framePreviewBox = signal<{ width: number; height: number } | null>(null);
  const dragStart = signal<{ x: number; y: number } | null>(null);
  const dragEnd = signal<{ x: number; y: number } | null>(null);
  let frameStrips: FrameStrip[] | null = null;
  const logoPreviewUrl = signal<string | null>(null);
  const compareBeforeUrl = signal<string | null>(null);
  const compareAfterUrl = signal<string | null>(null);
  const backdropMode = signal<"checker" | "dark" | "light">("checker");
  const showAfterDelogo = signal<boolean>(true);

  const extraction = signal<ExtractionResult | null>(null);
  const logoName = signal<string>(channelFromState(Marin.state()).serviceName ?? "");
  const nameManuallyEdited = signal<boolean>(false);

  let lastChKey = channelKey(channelFromState(Marin.state()));

  const stopState = Marin.on("state", (next) => {
    playerState.set(next);
    const ch = channelFromState(next);
    const key = channelKey(ch);
    if (key !== lastChKey) {
      lastChKey = key;
      if (!nameManuallyEdited() && ch.serviceName) {
        logoName.set(ch.serviceName);
      }
    }
  });

  cleanup(() => {
    stopState();
    for (const sig of [regionPreviewUrl, framePreviewUrl, logoPreviewUrl, compareBeforeUrl, compareAfterUrl]) {
      const u = sig();
      if (u) URL.revokeObjectURL(u);
    }
  });

  function updateLogoPreviewImage(res: ExtractionResult | null, mode: "checker" | "dark" | "light") {
    if (!res || res.activePixels === 0) {
      const prev = logoPreviewUrl();
      if (prev) URL.revokeObjectURL(prev);
      logoPreviewUrl.set(null);
      return;
    }
    const png = renderLogoPreviewPng(res.logo, mode);
    logoPreviewUrl.set(bytesToBlobUrl(png, logoPreviewUrl()));
  }

  function updateComparePreviews(
    res: ExtractionResult | null,
    frames: FrameSample[],
    reg: Region | null,
  ) {
    if (!res || !reg || frames.length === 0) {
      for (const sig of [compareBeforeUrl, compareAfterUrl]) {
        const u = sig();
        if (u) URL.revokeObjectURL(u);
        sig.set(null);
      }
      return;
    }
    const sample = frames[Math.min(frames.length - 1, Math.max(0, res.previewFrameIndex))];
    const beforePng = renderFrameSamplePng(
      sample,
      res.activePixels > 0 ? res.localBox : null,
    );
    compareBeforeUrl.set(bytesToBlobUrl(beforePng, compareBeforeUrl()));

    if (res.activePixels > 0) {
      const cleaned = applyDelogoToSample(sample, reg.x, reg.y, res.logo, 100, 0, 0);
      const afterPng = renderFrameSamplePng(cleaned, null);
      compareAfterUrl.set(bytesToBlobUrl(afterPng, compareAfterUrl()));
    } else {
      const prev = compareAfterUrl();
      if (prev) URL.revokeObjectURL(prev);
      compareAfterUrl.set(null);
    }
  }

  function clearSampleBuffer() {
    sampleBuffer.set([]);
    totalScannedFrames.set(0);
    extraction.set(null);
    updateLogoPreviewImage(null, backdropMode());
    updateComparePreviews(null, [], region());
  }

  function showRegionZoom(reg: Region | null) {
    if (reg && frameStrips) {
      const png = renderFrameStripsPng(frameStrips, reg, reg.width);
      regionPreviewUrl.set(bytesToBlobUrl(png, regionPreviewUrl()));
      return;
    }
    const prev = regionPreviewUrl();
    if (prev) URL.revokeObjectURL(prev);
    regionPreviewUrl.set(null);
  }

  function setRegion(next: Region | null) {
    region.set(next);
    showRegionZoom(next);
    clearSampleBuffer();
  }

  function adjustRegion(patch: Partial<Region>) {
    const current = region();
    if (!current) return;
    setRegion(sanitizeRegion({ ...current, ...patch }, frameSize()));
  }

  const dragResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => !busy() && framePreviewBox() !== null,
    onPanResponderGrant: (e) => {
      const p = { x: e.locationX, y: e.locationY };
      dragStart.set(p);
      dragEnd.set(p);
    },
    onPanResponderMove: (_e, g) => {
      const start = dragStart();
      if (start) dragEnd.set({ x: start.x + g.dx, y: start.y + g.dy });
    },
    onPanResponderRelease: () => {
      const start = dragStart();
      const end = dragEnd();
      dragStart.set(null);
      dragEnd.set(null);
      const size = frameSize();
      const box = framePreviewBox();
      if (!start || !end || !size || !box) return;
      const next = regionFromDrag(start, end, box, size);
      if (next) setRegion(next);
    },
    onPanResponderTerminate: () => {
      dragStart.set(null);
      dragEnd.set(null);
    },
  });

  async function detectResolutionAndPreview() {
    if (busy()) return;
    busy.set(true);
    statusText.set("映像の解像度を検出しています...");
    try {
      const detected = await detectDecodedFrameSize(1800);
      if (!detected) {
        statusText.set("映像フレームを取得できませんでした。再生中（一時停止解除）に実行してください。");
        return;
      }
      const prevSize = frameSize();
      frameSize.set(detected);
      if (prevSize && (prevSize.width !== detected.width || prevSize.height !== detected.height)) {
        setRegion(null);
      }

      const strips = await sampleFullFrame(detected);
      if (!strips) {
        statusText.set("映像フレームを取得できませんでした。再生中（一時停止解除）に実行してください。");
        return;
      }
      frameStrips = strips;
      const png = renderFrameStripsPng(
        strips,
        { x: 0, y: 0, width: detected.width, height: detected.height },
        480,
      );
      framePreviewUrl.set(bytesToBlobUrl(png, framePreviewUrl()));
      showRegionZoom(region());
      statusText.set(
        `解像度 ${detected.width}×${detected.height} の映像を取得しました。ロゴの範囲をドラッグしてください。`,
      );
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      statusText.set(`領域取得エラー: ${msg}`);
    } finally {
      busy.set(false);
    }
  }

  async function runSamplingAndExtract(append: boolean) {
    if (busy()) return;
    busy.set(true);
    try {
      const size = frameSize();
      const selected = region();
      if (!size || !selected) {
        statusText.set("「映像を取得」を押し、ロゴの範囲をドラッグで選択してから収集してください。");
        return;
      }
      const targetReg = samplingRegion(selected);

      const totalWanted = sampleCountOption();
      const everyMs = sampleIntervalMs();
      const batchSize = 40;
      let scannedInRun = 0;
      let runningBuffer: FrameSample[] = append ? sampleBuffer() : [];
      if (!append) {
        totalScannedFrames.set(0);
      }
      const priorScanned = append ? totalScannedFrames() : 0;
      let latestFrame: FrameSample | null = null;
      let actualReg: Region = targetReg;

      samplingStopMode.set("none");
      samplingActive.set(true);

      while (scannedInRun < totalWanted && samplingStopMode() === "none") {
        const chunkCount = Math.min(batchSize, totalWanted - scannedInRun);
        const chunkTimeoutMs = Math.max(2_500, chunkCount * Math.max(20, everyMs) + 2_500);
        statusText.set(
          `フレームスキャン中: ${scannedInRun} / ${totalWanted} 枚 (有効保持: ${runningBuffer.length} 枚)...`,
        );

        const chunk = await Marin.sampleFrames(actualReg, {
          count: chunkCount,
          everyMs,
          timeoutMs: chunkTimeoutMs,
        });

        if (samplingStopMode() === "cancel") {
          statusText.set("サンプリングを中止しました。");
          return;
        }
        if (chunk.length === 0) {
          break;
        }

        actualReg = {
          x: targetReg.x,
          y: targetReg.y,
          width: chunk[0].width,
          height: chunk[0].height,
        };
        scannedInRun += chunk.length;
        latestFrame = chunk[chunk.length - 1];
        // チャンク到着ごとに平坦な有効フレームのみを選別マージしてヒープ消費を抑える
        runningBuffer = mergeSampleBuffer(runningBuffer, chunk);
        sampleBuffer.set(runningBuffer);
        totalScannedFrames.set(priorScanned + scannedInRun);
        statusText.set(
          `フレームスキャン中: ${scannedInRun} / ${totalWanted} 枚 (有効保持: ${runningBuffer.length} 枚)`,
        );

        if (chunk.length < chunkCount) {
          // 一時停止などでタイムアウトした場合は収集できた分へ進む
          break;
        }
      }

      samplingActive.set(false);
      if (samplingStopMode() === "cancel") {
        statusText.set("サンプリングを中止しました。");
        return;
      }
      if (!latestFrame || runningBuffer.length === 0) {
        statusText.set("フレームを取得できませんでした。一時停止を解除して実行してください。");
        return;
      }

      await yieldTurn();
      const latestPng = renderFrameSamplePng(latestFrame, null);
      regionPreviewUrl.set(bytesToBlobUrl(latestPng, regionPreviewUrl()));

      const merged = runningBuffer;

      if (merged.length < 4) {
        statusText.set(
          `現在 ${merged.length} フレーム保持しています。抽出には合計 4 フレーム以上必要です。`,
        );
        return;
      }

      statusText.set(`${merged.length} フレームから透過ロゴを解析中 (0%)...`);
      await yieldTurn();
      const ch = channelFromState(playerState());
      const targetName = logoName().trim() || ch.serviceName || "抽出ロゴ";
      const result = await extractTransparentLogo(merged, {
        name: targetName,
        region: actualReg,
        frameSize: size,
        monoLogo: monoLogo(),
        onProgress: (pct, stage) => {
          statusText.set(`${stage} (${pct}%)...`);
        },
      });

      extraction.set(result);
      await yieldTurn();
      updateLogoPreviewImage(result, backdropMode());
      await yieldTurn();
      updateComparePreviews(result, merged, actualReg);
      statusText.set(result.message);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      statusText.set(`抽出エラー: ${msg}`);
    } finally {
      samplingActive.set(false);
      samplingStopMode.set("none");
      busy.set(false);
    }
  }

  async function reanalyzeBuffer(nextMono: boolean) {
    monoLogo.set(nextMono);
    const buf = sampleBuffer();
    const selected = region();
    if (buf.length < 4 || !selected || busy()) return;
    const reg = samplingRegion(selected);
    busy.set(true);
    statusText.set("収集済みフレームで再解析しています...");
    try {
      const ch = channelFromState(playerState());
      const targetName = logoName().trim() || ch.serviceName || "抽出ロゴ";
        const result = await extractTransparentLogo(buf, {
          name: targetName,
          region: reg,
          frameSize: frameSize(),
          monoLogo: nextMono,
          onProgress: (pct, stage) => {
            statusText.set(`${stage} (${pct}%)...`);
          },
        });
        extraction.set(result);
        await yieldTurn();
        updateLogoPreviewImage(result, backdropMode());
        await yieldTurn();
        updateComparePreviews(result, buf, reg);
      statusText.set(result.message);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      statusText.set(`再解析エラー: ${msg}`);
    } finally {
      busy.set(false);
    }
  }

  async function saveAndApply() {
    const res = extraction();
    if (!res || res.activePixels === 0 || busy()) return;
    busy.set(true);
    try {
      const ch = channelFromState(playerState());
      const size = frameSize() ?? { width: 1440, height: 1080 };
      const finalName = logoName().trim() || ch.serviceName || "抽出ロゴ";
      const entry = await saveExtractedLogo({
        logo: { ...res.logo, name: finalName },
        channel: ch,
        frameWidth: size.width,
        frameHeight: size.height,
        maxDp: res.maxDp,
        usedFrames: res.usedFrames,
      });
      Marin.setSettings({
        enabled: true,
        active_logo: entry.id,
      });
      statusText.set(`「${entry.name}」を保存し、ロゴ除去フィルタに適用しました。`);
      Marin.notify(`ロゴを保存しました: ${entry.name}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      statusText.set(`保存エラー: ${msg}`);
    } finally {
      busy.set(false);
    }
  }

  function StepRow(rowProps: {
    label: string;
    value: () => number;
    onStep: (delta: number) => void;
  }) {
    return (
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-xs text-muted-foreground w-12">{rowProps.label}</Text>
        <Text class="text-xs font-mono text-foreground w-14">{() => `${rowProps.value()}px`}</Text>
        <View class="flex-row gap-1">
          {([-16, -1, 1, 16] as const).map((delta) => (
            <View
              role="button"
              disabled={busy()}
              onPress={() => rowProps.onStep(delta)}
              class="rounded bg-muted px-2 py-1 items-center"
            >
              <Text class="text-xs text-foreground">{delta > 0 ? `+${delta}` : `${delta}`}</Text>
            </View>
          ))}
        </View>
      </View>
    );
  }

  return (
    <Scroll class="flex-1 bg-background" contentClass="gap-4 p-4">
      {() =>
        props.mode === "panel" ? (
          <View class="flex-row items-center justify-between rounded-lg bg-muted p-2.5">
            <Text class="text-xs text-muted-foreground flex-1">
              右上ロゴを隠さずシーク操作する場合は独立ウインドウを使用できます。
            </Text>
            <View
              role="button"
              onPress={() => Marin.openWindow("extract")}
              class="rounded bg-primary px-2.5 py-1.5 ml-2"
            >
              <Text class="text-xs text-primary-foreground">別窓で開く</Text>
            </View>
          </View>
        ) : null
      }

      <View class="rounded-lg border border-border p-3 gap-1.5">
        <View class="flex-row items-center justify-between">
          <Text class="text-sm font-semibold text-foreground">1. 対象映像とロゴ領域</Text>
          <View
            role="button"
            disabled={busy()}
            onPress={detectResolutionAndPreview}
            class="rounded bg-muted px-2.5 py-1"
          >
            <Text class="text-xs text-foreground">映像を取得</Text>
          </View>
        </View>
        <Text class="text-xs text-muted-foreground">
          {() => {
            const ch = channelFromState(playerState());
            const size = frameSize();
            const chLabel = ch.serviceName ?? (playerState().title || "未選局");
            const sizeLabel = size ? `${size.width}×${size.height}` : "解像度未検出";
            return `放送局: ${chLabel} / ${sizeLabel}`;
          }}
        </Text>


        {() => {
          const url = framePreviewUrl();
          const size = frameSize();
          if (!url || !size) return null;
          const displayAspect = (size.width * pixelAspect(size)) / size.height;
          return (
            <View class="gap-1 pt-1">
              <Text class="text-xs text-muted-foreground">映像上をドラッグしてロゴ領域を選択</Text>
              <View
                class="w-full rounded bg-muted overflow-hidden"
                style={{ aspectRatio: displayAspect, pointerEvents: "box-only" }}
                onLayout={(e) => framePreviewBox.set(e.bounds.size)}
                {...dragResponder.panHandlers}
              >
                <Image
                  src={url}
                  style={{
                    position: "absolute",
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                    objectFit: "fill",
                  }}
                />
                {() => {
                  const box = framePreviewBox();
                  if (!box) return null;
                  const start = dragStart();
                  const end = dragEnd();
                  const sx = box.width / size.width;
                  const sy = box.height / size.height;
                  const reg = region();
                  const rect =
                    start && end
                      ? {
                          left: Math.min(start.x, end.x),
                          top: Math.min(start.y, end.y),
                          width: Math.abs(end.x - start.x),
                          height: Math.abs(end.y - start.y),
                        }
                      : reg
                        ? {
                            left: reg.x * sx,
                            top: reg.y * sy,
                            width: reg.width * sx,
                            height: reg.height * sy,
                          }
                        : null;
                  if (!rect) return null;
                  return (
                    <View class="border-2 border-primary" style={{ position: "absolute", ...rect }} />
                  );
                }}
              </View>
            </View>
          );
        }}

        {() => {
          const url = regionPreviewUrl();
          const reg = region();
          const size = frameSize();
          const box = framePreviewBox();
          if (!url || !reg || !size || !box) return null;
          const aspect = (reg.width * pixelAspect(size)) / reg.height;
          const height = Math.min(240, box.width / aspect);
          return (
            <View class="gap-1 pt-1">
              <Text class="text-xs text-muted-foreground">選択範囲の拡大</Text>
              <Image
                src={url}
                class="rounded bg-muted self-center"
                style={{ width: height * aspect, height, objectFit: "fill" }}
              />
            </View>
          );
        }}

        {() => {
          const reg = region();
          if (!reg) return null;
          return (
            <View class="gap-1.5 pt-1">
              <StepRow label="X位置" value={() => reg.x} onStep={(d) => adjustRegion({ x: reg.x + d })} />
              <StepRow label="Y位置" value={() => reg.y} onStep={(d) => adjustRegion({ y: reg.y + d })} />
              <StepRow label="幅" value={() => reg.width} onStep={(d) => adjustRegion({ width: reg.width + d })} />
              <StepRow
                label="高さ"
                value={() => reg.height}
                onStep={(d) => adjustRegion({ height: reg.height + d })}
              />
            </View>
          );
        }}

      </View>

      <View class="rounded-lg border border-border p-3 gap-2.5">
        <Text class="text-sm font-semibold text-foreground">2. フレーム収集と透過ロゴ抽出</Text>
        <Text class="text-xs text-muted-foreground">
          暗い背景と明るい背景の両方が含まれると透過度とロゴ色を正確に分離できます。場面を変えて「追加収集」を重ねられます。
        </Text>

        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">1回のスキャン枚数</Text>
          <View class="flex-row gap-1.5">
            {([300, 600, 1200, 2400] as const).map((n) => (
              <View
                role="button"
                disabled={busy()}
                onPress={() => sampleCountOption.set(n)}
                class={
                  sampleCountOption() === n
                    ? "flex-1 rounded bg-primary py-1 items-center"
                    : "flex-1 rounded bg-muted py-1 items-center"
                }
              >
                <Text
                  class={
                    sampleCountOption() === n
                      ? "text-xs text-primary-foreground"
                      : "text-xs text-foreground"
                  }
                >
                  {`${n}枚`}
                </Text>
              </View>
            ))}
          </View>
        </View>

        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">サンプリング間隔</Text>
          <View class="flex-row gap-1.5">
            {([33, 50, 100, 200] as const).map((ms) => (
              <View
                role="button"
                disabled={busy()}
                onPress={() => sampleIntervalMs.set(ms)}
                class={
                  sampleIntervalMs() === ms
                    ? "flex-1 rounded bg-primary py-1 items-center"
                    : "flex-1 rounded bg-muted py-1 items-center"
                }
              >
                <Text
                  class={
                    sampleIntervalMs() === ms
                      ? "text-xs text-primary-foreground"
                      : "text-xs text-foreground"
                  }
                >
                  {`${ms}ms`}
                </Text>
              </View>
            ))}
          </View>
        </View>

        <View class="flex-row items-center justify-between pt-0.5">
          <Text class="text-xs text-foreground">モノクロロゴ（白色透かし）として色差を固定</Text>
          <Switch
            checked={monoLogo()}
            disabled={busy()}
            trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 justify-center"
            thumbClass="size-4 rounded-full bg-background checked:translate-x-4"
            onChange={(e) => void reanalyzeBuffer(e.checked)}
          />
        </View>

        <View class="flex-row gap-2 pt-1">
          <View
            role="button"
            disabled={busy()}
            onPress={() => void runSamplingAndExtract(false)}
            class="flex-1 rounded-lg bg-primary px-3 py-2 items-center"
          >
            <Text class="text-xs font-medium text-primary-foreground">
              {() => (busy() ? "処理中..." : "新規収集して抽出")}
            </Text>
          </View>
          <View
            role="button"
            disabled={busy() || sampleBuffer().length === 0}
            onPress={() => void runSamplingAndExtract(true)}
            class="flex-1 rounded-lg bg-muted px-3 py-2 items-center"
          >
            <Text class="text-xs font-medium text-foreground">追加収集して再抽出</Text>
          </View>
        </View>

        {() =>
          samplingActive() ? (
            <View class="flex-row gap-2">
              <View
                role="button"
                onPress={() => {
                  samplingStopMode.set("finish-early");
                }}
                class="flex-1 rounded bg-muted px-2.5 py-1.5 items-center"
              >
                <Text class="text-xs text-foreground">ここまでの枚数で抽出</Text>
              </View>
              <View
                role="button"
                onPress={() => {
                  samplingStopMode.set("cancel");
                }}
                class="rounded bg-muted px-3 py-1.5 items-center"
              >
                <Text class="text-xs text-muted-foreground">中止</Text>
              </View>
            </View>
          ) : null
        }

        {() =>
          sampleBuffer().length > 0 ? (
            <View class="flex-row items-center justify-between">
              <Text class="text-xs text-muted-foreground">
                {() =>
                  `有効フレーム保持: ${sampleBuffer().length} 枚 (累計スキャン: ${totalScannedFrames()} 枚)`
                }
              </Text>
              <View role="button" disabled={busy()} onPress={clearSampleBuffer}>
                <Text class="text-xs text-muted-foreground">バッファをクリア</Text>
              </View>
            </View>
          ) : null
        }

        <Text class="text-xs text-muted-foreground">{() => statusText()}</Text>
      </View>

      {() => {
        const res = extraction();
        if (!res) return null;
        return (
          <View class="rounded-lg border border-border p-3 gap-2.5">
            <Text class="text-sm font-semibold text-foreground">3. 抽出結果と保存</Text>
            <Text class="text-xs text-muted-foreground">
              {() =>
                `座標 (${res.logo.x}, ${res.logo.y}) / サイズ ${res.logo.width}×${res.logo.height} / 最大不透明度 ${(res.maxDp / 10).toFixed(1)}%`
              }
            </Text>
            <Text class="text-xs text-muted-foreground">
              {() =>
                `有効フレーム ${res.usedFrames}/${res.totalFrames} 枚 / 背景輝度幅 ${res.lumaSpreadPercent}%`
              }
            </Text>

            {() => {
              const lUrl = logoPreviewUrl();
              if (!lUrl) return null;
              return (
                <View class="gap-1.5">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-xs text-muted-foreground">抽出透過ロゴ</Text>
                    <View class="flex-row gap-1">
                      {(
                        [
                          ["checker", "格子"],
                          ["dark", "暗"],
                          ["light", "明"],
                        ] as const
                      ).map(([mode, label]) => (
                        <View
                          role="button"
                          onPress={() => {
                            backdropMode.set(mode);
                            updateLogoPreviewImage(extraction(), mode);
                          }}
                          class={
                            backdropMode() === mode
                              ? "rounded bg-primary px-2 py-0.5"
                              : "rounded bg-muted px-2 py-0.5"
                          }
                        >
                          <Text
                            class={
                              backdropMode() === mode
                                ? "text-xs text-primary-foreground"
                                : "text-xs text-foreground"
                            }
                          >
                            {label}
                          </Text>
                        </View>
                      ))}
                    </View>
                  </View>
                  <Image src={lUrl} class="w-full h-24 rounded bg-muted" />
                </View>
              );
            }}

            {() => {
              const bUrl = compareBeforeUrl();
              const aUrl = compareAfterUrl();
              const shownUrl = showAfterDelogo() && aUrl ? aUrl : bUrl;
              if (!shownUrl) return null;
              return (
                <View class="gap-1.5">
                  <View class="flex-row items-center justify-between">
                    <Text class="text-xs text-muted-foreground">サンプルフレーム除去テスト</Text>
                    <View class="flex-row gap-1">
                      <View
                        role="button"
                        onPress={() => showAfterDelogo.set(false)}
                        class={
                          !showAfterDelogo()
                            ? "rounded bg-primary px-2 py-0.5"
                            : "rounded bg-muted px-2 py-0.5"
                        }
                      >
                        <Text
                          class={
                            !showAfterDelogo()
                              ? "text-xs text-primary-foreground"
                              : "text-xs text-foreground"
                          }
                        >
                          除去前
                        </Text>
                      </View>
                      <View
                        role="button"
                        disabled={!aUrl}
                        onPress={() => showAfterDelogo.set(true)}
                        class={
                          showAfterDelogo()
                            ? "rounded bg-primary px-2 py-0.5"
                            : "rounded bg-muted px-2 py-0.5"
                        }
                      >
                        <Text
                          class={
                            showAfterDelogo()
                              ? "text-xs text-primary-foreground"
                              : "text-xs text-foreground"
                          }
                        >
                          除去後
                        </Text>
                      </View>
                    </View>
                  </View>
                  <Image src={shownUrl} class="w-full h-28 rounded bg-muted" />
                </View>
              );
            }}

            <View class="gap-1">
              <Text class="text-xs text-muted-foreground">保存名（放送局名）</Text>
              <Input
                value={logoName()}
                placeholder="放送局名を入力"
                class="rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
                onChange={(e) => {
                  nameManuallyEdited.set(true);
                  logoName.set(e.value);
                }}
              />
            </View>

            <View
              role="button"
              disabled={busy() || res.activePixels === 0}
              onPress={() => void saveAndApply()}
              class="rounded-lg bg-primary px-4 py-2.5 items-center"
            >
              <Text class="text-sm font-medium text-primary-foreground">
                保存してロゴ除去に適用 (.lgd)
              </Text>
            </View>
          </View>
        );
      }}
    </Scroll>
  );
}
