import { exists } from "fs/promises";
import { Marin, type FilterSpec } from "@marin/host";
import {
  channelFromState,
  channelKey,
  readSettings,
  resolveLogoSelection,
  type SavedLogoEntry,
} from "./src/settings";
import { isCatalogUpdatedMessage, loadCatalog } from "./src/store";

let currentSettings = readSettings(Marin.settings());
let currentState = Marin.state();
let lastChannelKey = channelKey(channelFromState(currentState));
let catalog: SavedLogoEntry[] = [];
let verifiedPaths = new Set<string>();
let lastFilterJson = "";
let syncRevision = 0;

async function syncFilters(): Promise<void> {
  const rev = ++syncRevision;
  const resolved = resolveLogoSelection(currentSettings, currentState, catalog);

  let filters: FilterSpec[] = [];
  if (resolved.filter) {
    const lgdPath = resolved.filter.params.lgd;
    let fileOk = resolved.source === "external" || verifiedPaths.has(lgdPath);
    if (!fileOk) {
      try {
        fileOk = await exists(lgdPath);
        if (fileOk) verifiedPaths.add(lgdPath);
      } catch {
        fileOk = false;
      }
    }
    if (rev !== syncRevision) return;
    if (fileOk) {
      filters = [resolved.filter];
    }
  }

  const nextJson = JSON.stringify(filters);
  if (nextJson !== lastFilterJson) {
    lastFilterJson = nextJson;
    Marin.setFilters(filters);
  }
}

async function reloadCatalogAndSync(): Promise<void> {
  verifiedPaths = new Set<string>();
  catalog = await loadCatalog();
  await syncFilters();
}

Marin.registerCommand(
  {
    id: "delogo.open-extract",
    label: "透過ロゴ抽出ウインドウを開く",
  },
  () => {
    Marin.openWindow("extract");
  },
);

Marin.registerCommand(
  {
    id: "delogo.toggle",
    label: "ロゴ除去の有効・無効を切り替え",
  },
  () => {
    const next = !currentSettings.enabled;
    currentSettings = { ...currentSettings, enabled: next };
    Marin.setSettings({ enabled: next });
    Marin.notify(next ? "ロゴ除去: 有効" : "ロゴ除去: 無効");
  },
);

Marin.on("settings", (raw) => {
  currentSettings = readSettings(raw);
  void syncFilters();
});

Marin.on("state", (nextState) => {
  currentState = nextState;
  const nextKey = channelKey(channelFromState(nextState));
  if (nextKey !== lastChannelKey) {
    lastChannelKey = nextKey;
    void syncFilters();
  }
});

Marin.on("tuned", () => {
  currentState = Marin.state();
  lastChannelKey = channelKey(channelFromState(currentState));
  void syncFilters();
});

Marin.on("message", (msg) => {
  if (isCatalogUpdatedMessage(msg)) {
    void reloadCatalogAndSync();
  }
});

void reloadCatalogAndSync();
