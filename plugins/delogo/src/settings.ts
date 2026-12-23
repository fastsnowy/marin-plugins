import type { DelogoFilter, FilterScope, SettingValues, State } from "@marin/host";

export const EXTERNAL_LOGO_ID = "__external__";

export interface DelogoPluginSettings {
  enabled: boolean;
  scope: FilterScope;
  auto_match: boolean;
  active_logo: string;
  external_lgd: string;
  logo_index: number;
  strength: number;
  offset_x: number;
  offset_y: number;
  logo_dir: string;
}

export const DEFAULT_SETTINGS: DelogoPluginSettings = {
  enabled: true,
  scope: "capture",
  auto_match: true,
  active_logo: "",
  external_lgd: "",
  logo_index: 0,
  strength: 100,
  offset_x: 0,
  offset_y: 0,
  logo_dir: "",
};

export interface SavedLogoEntry {
  id: string;
  name: string;
  lgdPath: string;
  serviceName: string | null;
  networkId: number | null;
  serviceId: number | null;
  frameWidth: number;
  frameHeight: number;
  x: number;
  y: number;
  width: number;
  height: number;
  maxDp: number;
  usedFrames: number;
  createdAt: number;
}

export interface ChannelContext {
  serviceName: string | null;
  networkId: number | null;
  serviceId: number | null;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function readSettings(raw?: SettingValues | null): DelogoPluginSettings {
  if (!raw) return { ...DEFAULT_SETTINGS };
  const rawScope = raw.scope;
  const scope: FilterScope =
    rawScope === "all" || rawScope === "playback" || rawScope === "capture"
      ? rawScope
      : DEFAULT_SETTINGS.scope;

  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_SETTINGS.enabled,
    scope,
    auto_match: typeof raw.auto_match === "boolean" ? raw.auto_match : DEFAULT_SETTINGS.auto_match,
    active_logo: typeof raw.active_logo === "string" ? raw.active_logo : DEFAULT_SETTINGS.active_logo,
    external_lgd:
      typeof raw.external_lgd === "string" ? raw.external_lgd : DEFAULT_SETTINGS.external_lgd,
    logo_index: clampInt(raw.logo_index, DEFAULT_SETTINGS.logo_index, 0, 64),
    strength: clampInt(raw.strength, DEFAULT_SETTINGS.strength, 0, 100),
    offset_x: clampInt(raw.offset_x, DEFAULT_SETTINGS.offset_x, -512, 512),
    offset_y: clampInt(raw.offset_y, DEFAULT_SETTINGS.offset_y, -512, 512),
    logo_dir: typeof raw.logo_dir === "string" ? raw.logo_dir : DEFAULT_SETTINGS.logo_dir,
  };
}

export function channelFromState(state: State): ChannelContext {
  const serviceName = state.service?.name ?? state.program?.service ?? null;
  const networkId = state.service?.networkId ?? state.program?.networkId ?? null;
  const serviceId = state.service?.serviceId ?? state.program?.serviceId ?? null;
  return {
    serviceName: serviceName && serviceName.trim() ? serviceName.trim() : null,
    networkId: typeof networkId === "number" ? networkId : null,
    serviceId: typeof serviceId === "number" ? serviceId : null,
  };
}

export function channelKey(ch: ChannelContext): string {
  return `${ch.networkId ?? ""}:${ch.serviceId ?? ""}:${ch.serviceName ?? ""}`;
}

export function normalizeChannelName(name: string): string {
  let out = "";
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i);
    // 全角英数記号 -> 半角
    if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x3000) {
      out += " ";
    } else {
      out += name[i];
    }
  }
  return out.trim().replace(/\s+/g, " ").toLowerCase();
}

export function fileBaseName(path: string): string {
  const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return idx >= 0 ? path.slice(idx + 1) : path;
}

export interface ResolvedLogo {
  enabled: boolean;
  source: "auto" | "manual" | "external" | "none";
  entry: SavedLogoEntry | null;
  lgdPath: string | null;
  logoIndex: number;
  label: string;
  filter: DelogoFilter | null;
}

/**
 * 設定値・再生状態・保存済みロゴ一覧から現在適用すべきロゴと `DelogoFilter` を決定する。
 */
export function resolveLogoSelection(
  settings: DelogoPluginSettings,
  state: State,
  catalog: SavedLogoEntry[],
): ResolvedLogo {
  const ch = channelFromState(state);
  let source: ResolvedLogo["source"] = "none";
  let entry: SavedLogoEntry | null = null;
  let lgdPath: string | null = null;
  let logoIndex = 0;
  let label = "未選択";

  if (settings.auto_match) {
    if (ch.networkId != null && ch.serviceId != null) {
      entry =
        catalog.find((item) => item.networkId === ch.networkId && item.serviceId === ch.serviceId) ??
        null;
    }
    if (!entry && ch.serviceName) {
      const target = normalizeChannelName(ch.serviceName);
      entry =
        catalog.find(
          (item) => item.serviceName != null && normalizeChannelName(item.serviceName) === target,
        ) ?? null;
    }
    if (entry) {
      source = "auto";
      lgdPath = entry.lgdPath;
      logoIndex = 0;
      label = entry.name;
    }
  }

  const extPath = settings.external_lgd.trim();
  if (!lgdPath) {
    if (settings.active_logo === EXTERNAL_LOGO_ID && extPath) {
      source = "external";
      lgdPath = extPath;
      logoIndex = settings.logo_index;
      label = fileBaseName(extPath);
    } else if (settings.active_logo) {
      const picked = catalog.find((item) => item.id === settings.active_logo) ?? null;
      if (picked) {
        source = "manual";
        entry = picked;
        lgdPath = picked.lgdPath;
        logoIndex = 0;
        label = picked.name;
      }
    }
  }

  if (!lgdPath && extPath) {
    source = "external";
    lgdPath = extPath;
    logoIndex = settings.logo_index;
    label = fileBaseName(extPath);
  }

  const filter: DelogoFilter | null =
    settings.enabled && lgdPath && settings.strength > 0
      ? {
          name: "delogo",
          params: {
            lgd: lgdPath,
            logoIndex,
            strength: settings.strength,
            offsetX: settings.offset_x,
            offsetY: settings.offset_y,
          },
          scope: settings.scope,
        }
      : null;

  return {
    enabled: settings.enabled,
    source,
    entry,
    lgdPath,
    logoIndex,
    label,
    filter,
  };
}
