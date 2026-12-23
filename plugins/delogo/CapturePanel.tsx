import { cleanup, host, Image, mount, Scroll, signal, Text, View } from "nsh";
import { Slider, Switch } from "nsh/base";
import { Marin, type FilterScope, type SettingValues } from "@marin/host";
import { renderLogoPreviewPng } from "./src/png";
import {
  DEFAULT_SETTINGS,
  EXTERNAL_LOGO_ID,
  channelFromState,
  channelKey,
  fileBaseName,
  readSettings,
  resolveLogoSelection,
  type DelogoPluginSettings,
  type SavedLogoEntry,
} from "./src/settings";
import {
  deleteSavedLogo,
  getLogosDir,
  isCatalogUpdatedMessage,
  loadCatalog,
  readSavedLogoData,
  revealLogosDir,
} from "./src/store";

Marin.attach(host.params.marin as string);

const settings = signal<DelogoPluginSettings>(readSettings(Marin.settings()));
const playerState = signal(Marin.state());
const catalog = signal<SavedLogoEntry[]>([]);
const selectedPreviewUrl = signal<string | null>(null);
const previewedLogoId = signal<string>("");

let lastChKey = channelKey(channelFromState(Marin.state()));

Marin.on("settings", (raw) => {
  settings.set(readSettings(raw));
  void syncPreviewForResolved();
});
Marin.on("state", (next) => {
  playerState.set(next);
  const nextKey = channelKey(channelFromState(next));
  if (nextKey !== lastChKey) {
    lastChKey = nextKey;
    void syncPreviewForResolved();
  }
});
Marin.on("message", (msg) => {
  if (isCatalogUpdatedMessage(msg)) {
    void refreshCatalog();
  }
});

function updateSettings(patch: Partial<DelogoPluginSettings>) {
  const next = { ...settings(), ...patch };
  settings.set(next);
  const rawPatch: SettingValues = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) {
      rawPatch[k] = v as string | number | boolean;
    }
  }
  Marin.setSettings(rawPatch);
}

async function refreshCatalog() {
  const items = await loadCatalog();
  catalog.set(items);
  await syncPreviewForResolved();
}

async function syncPreviewForResolved() {
  const resolved = resolveLogoSelection(settings(), playerState(), catalog());
  const targetId = resolved.entry?.id ?? "";
  if (!resolved.entry) {
    previewedLogoId.set("");
    const prev = selectedPreviewUrl();
    if (prev) URL.revokeObjectURL(prev);
    selectedPreviewUrl.set(null);
    return;
  }
  if (targetId === previewedLogoId() && selectedPreviewUrl()) {
    return;
  }
  const logo = await readSavedLogoData(resolved.entry);
  if (!logo) {
    previewedLogoId.set("");
    const prev = selectedPreviewUrl();
    if (prev) URL.revokeObjectURL(prev);
    selectedPreviewUrl.set(null);
    return;
  }
  const png = renderLogoPreviewPng(logo, "checker");
  const copy = new Uint8Array(png.byteLength);
  copy.set(png);
  const nextUrl = URL.createObjectURL(new Blob([copy], { type: "image/png" }));
  const prev = selectedPreviewUrl();
  selectedPreviewUrl.set(nextUrl);
  previewedLogoId.set(targetId);
  if (prev) URL.revokeObjectURL(prev);
}

function selectManualLogo(id: string) {
  updateSettings({
    enabled: true,
    auto_match: false,
    active_logo: id,
  });
  void syncPreviewForResolved();
}

async function handleRevealLogosDir() {
  try {
    await revealLogosDir();
  } catch (e: unknown) {
    Marin.notify(`保存先フォルダを開けませんでした: ${e instanceof Error ? e.message : String(e)}`, "error");
  }
}

async function handleDeleteLogo(id: string) {
  const next = await deleteSavedLogo(id);
  catalog.set(next);
  if (settings().active_logo === id) {
    updateSettings({ active_logo: next[0]?.id ?? "" });
  }
  await syncPreviewForResolved();
}

void refreshCatalog();

function sourceBadgeLabel(source: "auto" | "manual" | "external" | "none"): string {
  switch (source) {
    case "auto":
      return "自動一致";
    case "manual":
      return "手動選択";
    case "external":
      return "外部ファイル";
    default:
      return "未選択";
  }
}

function CapturePanel() {
  cleanup(() => {
    const prev = selectedPreviewUrl();
    if (prev) URL.revokeObjectURL(prev);
  });

  const resolved = () => resolveLogoSelection(settings(), playerState(), catalog());

  return (
    <Scroll class="flex-1 bg-background" contentClass="gap-4 p-4">
      <View class="rounded-lg border border-border p-3 gap-1.5">
        <View class="flex-row items-center justify-between">
          <Text class="text-sm font-semibold text-foreground">キャプチャのロゴ除去</Text>
          <Switch
            checked={settings().enabled}
            trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 justify-center"
            thumbClass="size-4 rounded-full bg-background checked:translate-x-4"
            onChange={(e) => updateSettings({ enabled: e.checked })}
          />
        </View>
        <Text class="text-xs text-muted-foreground">
          {() => {
            const ch = channelFromState(playerState());
            return `対象番組の局: ${ch.serviceName ?? "不明"}`;
          }}
        </Text>
        <Text class="text-xs text-foreground">
          {() => {
            const r = resolved();
            if (!r.enabled) return `状態: 無効（選択候補: ${r.label}）`;
            if (!r.lgdPath) return "状態: 適用可能なロゴがありません";
            return `適用中: ${r.label} (${sourceBadgeLabel(r.source)})`;
          }}
        </Text>

        {() => {
          const url = selectedPreviewUrl();
          return url ? <Image src={url} class="w-full h-16 rounded bg-muted mt-1" /> : null;
        }}
      </View>

      <View class="rounded-lg border border-border p-3 gap-3">
        <View class="flex-row items-center justify-between">
          <Text class="text-xs text-foreground">放送局からロゴを自動選択</Text>
          <Switch
            checked={settings().auto_match}
            trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 justify-center"
            thumbClass="size-4 rounded-full bg-background checked:translate-x-4"
            onChange={(e) => {
              updateSettings({ auto_match: e.checked });
              void syncPreviewForResolved();
            }}
          />
        </View>

        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">適用対象</Text>
          <View class="flex-row gap-1.5">
            {(
              [
                ["capture", "キャプチャのみ"],
                ["all", "両方"],
                ["playback", "再生のみ"],
              ] as const
            ).map(([val, label]) => (
              <View
                role="button"
                onPress={() => updateSettings({ scope: val as FilterScope })}
                class={
                  settings().scope === val
                    ? "flex-1 rounded bg-primary py-1.5 items-center"
                    : "flex-1 rounded bg-muted py-1.5 items-center"
                }
              >
                <Text
                  class={
                    settings().scope === val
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

        <View class="gap-1">
          <View class="flex-row justify-between">
            <Text class="text-xs text-foreground">除去強度</Text>
            <View
              role="button"
              onPress={() => updateSettings({ strength: DEFAULT_SETTINGS.strength })}
            >
              <Text class="text-xs text-muted-foreground">{() => `${settings().strength}%`}</Text>
            </View>
          </View>
          <Slider
            min={0}
            max={100}
            step={1}
            value={settings().strength}
            class="h-5 w-full justify-center"
            indicatorClass="h-1.5 rounded-full bg-muted"
            rangeClass="rounded-full bg-primary"
            thumbClass="size-4 rounded-full bg-foreground"
            onChange={(e) => updateSettings({ strength: e.value as number })}
          />
        </View>

        <View class="gap-1">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs text-foreground">X位置補正</Text>
            <View class="flex-row items-center gap-1">
              <View
                role="button"
                onPress={() => updateSettings({ offset_x: settings().offset_x - 1 })}
                class="rounded bg-muted px-2 py-0.5"
              >
                <Text class="text-xs text-foreground">-1</Text>
              </View>
              <View role="button" onPress={() => updateSettings({ offset_x: 0 })} class="px-1.5">
                <Text class="text-xs font-mono text-muted-foreground">
                  {() => `${settings().offset_x}px`}
                </Text>
              </View>
              <View
                role="button"
                onPress={() => updateSettings({ offset_x: settings().offset_x + 1 })}
                class="rounded bg-muted px-2 py-0.5"
              >
                <Text class="text-xs text-foreground">+1</Text>
              </View>
            </View>
          </View>
          <Slider
            min={-64}
            max={64}
            step={1}
            value={Math.max(-64, Math.min(64, settings().offset_x))}
            class="h-5 w-full justify-center"
            indicatorClass="h-1.5 rounded-full bg-muted"
            rangeClass="rounded-full bg-primary"
            thumbClass="size-4 rounded-full bg-foreground"
            onChange={(e) => updateSettings({ offset_x: e.value as number })}
          />
        </View>

        <View class="gap-1">
          <View class="flex-row items-center justify-between">
            <Text class="text-xs text-foreground">Y位置補正</Text>
            <View class="flex-row items-center gap-1">
              <View
                role="button"
                onPress={() => updateSettings({ offset_y: settings().offset_y - 1 })}
                class="rounded bg-muted px-2 py-0.5"
              >
                <Text class="text-xs text-foreground">-1</Text>
              </View>
              <View role="button" onPress={() => updateSettings({ offset_y: 0 })} class="px-1.5">
                <Text class="text-xs font-mono text-muted-foreground">
                  {() => `${settings().offset_y}px`}
                </Text>
              </View>
              <View
                role="button"
                onPress={() => updateSettings({ offset_y: settings().offset_y + 1 })}
                class="rounded bg-muted px-2 py-0.5"
              >
                <Text class="text-xs text-foreground">+1</Text>
              </View>
            </View>
          </View>
          <Slider
            min={-64}
            max={64}
            step={1}
            value={Math.max(-64, Math.min(64, settings().offset_y))}
            class="h-5 w-full justify-center"
            indicatorClass="h-1.5 rounded-full bg-muted"
            rangeClass="rounded-full bg-primary"
            thumbClass="size-4 rounded-full bg-foreground"
            onChange={(e) => updateSettings({ offset_y: e.value as number })}
          />
        </View>
      </View>

      <View class="rounded-lg border border-border p-3 gap-2">
        <View class="flex-row items-center justify-between">
          <Text class="text-sm font-semibold text-foreground">保存済みロゴデータ</Text>
          <Text class="text-xs text-muted-foreground">{() => `${catalog().length} 件`}</Text>
        </View>

        <View class="gap-1">
          <Text class="text-xs text-muted-foreground">
            {`保存先: ${getLogosDir()}`}
          </Text>
          <View class="flex-row gap-1.5">
            <View
              role="button"
              onPress={() => void handleRevealLogosDir()}
              class="flex-1 rounded bg-muted py-1.5 items-center"
            >
              <Text class="text-xs text-foreground">フォルダを開く</Text>
            </View>
            <View
              role="button"
              onPress={() => Marin.run({ type: "openSettings", page: "plugins" })}
              class="flex-1 rounded bg-muted py-1.5 items-center"
            >
              <Text class="text-xs text-foreground">保存先を変更</Text>
            </View>
          </View>
        </View>

        {() => {
          const ext = settings().external_lgd.trim();
          const items = catalog();
          const activePath = resolved().lgdPath;

          if (items.length === 0 && !ext) {
            return (
              <Text class="text-xs text-muted-foreground">
                抽出済みのロゴがありません。下のボタンから再生映像のロゴを抽出できます。
              </Text>
            );
          }

          return (
            <View class="gap-1.5">
              {items.map((item) => {
                const isSelected = () => activePath === item.lgdPath;
                return (
                  <View
                    class={
                      isSelected()
                        ? "rounded-md border border-primary bg-muted p-2 gap-1"
                        : "rounded-md border border-border p-2 gap-1"
                    }
                  >
                    <View class="flex-row items-center justify-between">
                      <View
                        role="button"
                        onPress={() => selectManualLogo(item.id)}
                        class="flex-1 pr-2"
                      >
                        <Text class="text-xs font-medium text-foreground">{item.name}</Text>
                        <Text class="text-xs text-muted-foreground">
                          {`${item.frameWidth}×${item.frameHeight} / (${item.x}, ${item.y}) ${item.width}×${item.height}`}
                        </Text>
                      </View>
                      <View
                        role="button"
                        onPress={() => void handleDeleteLogo(item.id)}
                        class="rounded bg-muted px-2 py-1"
                      >
                        <Text class="text-xs text-muted-foreground">削除</Text>
                      </View>
                    </View>
                  </View>
                );
              })}

              {ext ? (
                <View
                  role="button"
                  onPress={() => selectManualLogo(EXTERNAL_LOGO_ID)}
                  class={
                    activePath === ext
                      ? "rounded-md border border-primary bg-muted p-2 gap-0.5"
                      : "rounded-md border border-border p-2 gap-0.5"
                  }
                >
                  <Text class="text-xs font-medium text-foreground">
                    {`外部ファイル: ${fileBaseName(ext)}`}
                  </Text>
                  <Text class="text-xs text-muted-foreground">
                    {`ロゴ番号 #${settings().logo_index}`}
                  </Text>
                </View>
              ) : null}
            </View>
          );
        }}

        <View
          role="button"
          onPress={() => Marin.openWindow("extract")}
          class="rounded-lg bg-primary px-4 py-2 items-center mt-1"
        >
          <Text class="text-xs font-medium text-primary-foreground">
            透過ロゴ抽出ウインドウを開く
          </Text>
        </View>
      </View>
    </Scroll>
  );
}

mount(() => <CapturePanel />);
