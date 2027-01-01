import type { PlaybackMode, SettingValues, State } from "@marin/host";

export type RecordMode = "confirm" | "panel" | "auto" | "manual";
export type PlaybackTargets = "all" | "live" | "recorded";
export type UpdateWorkStatusMode = "untracked_or_wanna" | "always_watching" | "none";

export interface AnnictPluginSettings {
  enabled: boolean;
  threshold_percent: number;
  record_mode: RecordMode;
  anime_only: boolean;
  playback_targets: PlaybackTargets;
  skip_recorded: boolean;
  update_work_status: UpdateWorkStatusMode;
}

export const DEFAULT_SETTINGS: AnnictPluginSettings = {
  enabled: true,
  threshold_percent: 75,
  record_mode: "confirm",
  anime_only: true,
  playback_targets: "all",
  skip_recorded: true,
  update_work_status: "untracked_or_wanna",
};

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function readSettings(raw?: SettingValues | null): AnnictPluginSettings {
  if (!raw) return { ...DEFAULT_SETTINGS };

  const rawMode = raw.record_mode;
  const record_mode: RecordMode =
    rawMode === "confirm" || rawMode === "panel" || rawMode === "auto" || rawMode === "manual"
      ? rawMode
      : DEFAULT_SETTINGS.record_mode;

  const rawTargets = raw.playback_targets;
  const playback_targets: PlaybackTargets =
    rawTargets === "all" || rawTargets === "live" || rawTargets === "recorded"
      ? rawTargets
      : DEFAULT_SETTINGS.playback_targets;

  const rawWorkStatus = raw.update_work_status;
  const update_work_status: UpdateWorkStatusMode =
    rawWorkStatus === "untracked_or_wanna" ||
    rawWorkStatus === "always_watching" ||
    rawWorkStatus === "none"
      ? rawWorkStatus
      : DEFAULT_SETTINGS.update_work_status;

  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_SETTINGS.enabled,
    threshold_percent: clampInt(raw.threshold_percent, DEFAULT_SETTINGS.threshold_percent, 10, 100),
    record_mode,
    anime_only: typeof raw.anime_only === "boolean" ? raw.anime_only : DEFAULT_SETTINGS.anime_only,
    playback_targets,
    skip_recorded:
      typeof raw.skip_recorded === "boolean" ? raw.skip_recorded : DEFAULT_SETTINGS.skip_recorded,
    update_work_status,
  };
}

export function shouldSkipEpisode(
  episode: { viewerDidTrack: boolean } | null,
  settings: AnnictPluginSettings,
): boolean {
  return settings.skip_recorded && episode !== null && episode.viewerDidTrack;
}

export function isPlaybackModeTargeted(mode: PlaybackMode, targets: PlaybackTargets): boolean {
  if (mode === "idle") return false;
  if (targets === "all") return mode === "live" || mode === "recorded" || mode === "file";
  if (targets === "live") return mode === "live";
  return mode === "recorded" || mode === "file";
}

/**
 * EPG ジャンル配列からアニメ番組かどうかを判定する。
 * ジャンル情報自体が存在しない場合（ローカルTS再生など）は `null` を返す。
 */
export function detectAnimeGenre(genres?: string[] | null): boolean | null {
  if (!genres || genres.length === 0) return null;
  for (const g of genres) {
    if (g.includes("アニメ")) return true;
  }
  return false;
}

export interface EligibilityResult {
  eligible: boolean;
  reason: string | null;
}

export function evaluateEligibility(state: State, settings: AnnictPluginSettings): EligibilityResult {
  if (!settings.enabled) {
    return { eligible: false, reason: "プラグインが無効です" };
  }
  if (state.mode === "idle") {
    return { eligible: false, reason: "再生待機中" };
  }
  if (state.failed) {
    return { eligible: false, reason: "再生エラーのため停止中" };
  }
  if (!isPlaybackModeTargeted(state.mode, settings.playback_targets)) {
    return {
      eligible: false,
      reason:
        settings.playback_targets === "live"
          ? "ライブ放送のみ対象に設定されています"
          : "録画・ファイル再生のみ対象に設定されています",
    };
  }
  if (settings.anime_only && detectAnimeGenre(state.program?.genres) === false) {
    return { eligible: false, reason: "アニメ以外の番組ジャンルです" };
  }
  return { eligible: true, reason: null };
}
