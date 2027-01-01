import { Storage } from "nsh";
import type {
  AnnictEpisode,
  AnnictRatingState,
  AnnictViewer,
  AnnictWork,
} from "./annict";
import type { StoredOAuthSession } from "./oauth";
import type { ExtractedMediaContext } from "./title";

export const SNAPSHOT_STORAGE_KEY = "annict.snapshot.v1";
export const SERIES_MAP_STORAGE_KEY = "annict.seriesMap.v1";
export const PROGRESS_STORAGE_KEY = "annict.progress.v1";
export const OAUTH_SESSION_STORAGE_KEY = "annict.oauth.v1";

export type OAuthAuthState =
  | "unconfigured"
  | "logged_out"
  | "exchanging"
  | "authenticated";

export type SessionLifecycleStatus =
  | "idle"
  | "ineligible"
  | "unauthenticated"
  | "resolving"
  | "unmatched"
  | "tracking"
  | "already_recorded"
  | "pending_confirm"
  | "recording"
  | "recorded"
  | "skipped"
  | "error";

export interface SharedSessionSnapshot {
  revision: number;
  updatedAt: number;
  authState: OAuthAuthState;
  authMessage: string | null;
  status: SessionLifecycleStatus;
  statusMessage: string | null;
  ineligibleReason: string | null;
  sessionKey: string | null;
  watchedMs: number;
  durationMs: number | null;
  progressPercent: number;
  thresholdPercent: number;
  thresholdReached: boolean;
  isPlaying: boolean;
  context: ExtractedMediaContext | null;
  pinnedWorkAnnictId: number | null;
  candidates: AnnictWork[];
  selectedWork: AnnictWork | null;
  selectedEpisode: AnnictEpisode | null;
  viewer: AnnictViewer | null;
}

export function createEmptySnapshot(thresholdPercent = 75): SharedSessionSnapshot {
  return {
    revision: 0,
    updatedAt: Date.now(),
    authState: "unconfigured",
    authMessage: null,
    status: "idle",
    statusMessage: null,
    ineligibleReason: null,
    sessionKey: null,
    watchedMs: 0,
    durationMs: null,
    progressPercent: 0,
    thresholdPercent,
    thresholdReached: false,
    isPlaying: false,
    context: null,
    pinnedWorkAnnictId: null,
    candidates: [],
    selectedWork: null,
    selectedEpisode: null,
    viewer: null,
  };
}

/** 入力中の評価とコメントは、番組が変わるか記録が完了するまでを有効とする。 */
export function shouldResetDraft(
  prev: SharedSessionSnapshot,
  next: SharedSessionSnapshot,
): boolean {
  return (
    prev.sessionKey !== next.sessionKey ||
    (prev.status !== "recorded" && next.status === "recorded")
  );
}

export type PluginActionMessage =
  | { type: "request-snapshot" }
  | { type: "oauth-open-authorize" }
  | { type: "oauth-exchange-code"; code: string }
  | { type: "oauth-logout" }
  | { type: "verify-auth" }
  | { type: "retry-resolve" }
  | { type: "manual-search"; query: string }
  | { type: "select-work"; workAnnictId: number; pinForSeries: boolean }
  | { type: "clear-work-pin" }
  | { type: "select-episode"; episodeAnnictId: number }
  | {
      type: "submit-record";
      sessionKey: string | null;
      ratingState: AnnictRatingState | null;
      comment: string | null;
      closeConfirmWindow: boolean;
    }
  | {
      type: "skip-session";
      sessionKey: string | null;
      closeConfirmWindow: boolean;
    }
  | { type: "reset-progress" };

export type PluginBroadcastMessage = {
  type: "snapshot";
  snapshot: SharedSessionSnapshot;
};

export type PluginMessage = PluginActionMessage | PluginBroadcastMessage;

export function isPluginMessage(data: unknown): data is PluginMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    typeof (data as { type?: unknown }).type === "string"
  );
}

export function isSnapshotMessage(data: unknown): data is PluginBroadcastMessage {
  return (
    isPluginMessage(data) &&
    data.type === "snapshot" &&
    typeof (data as PluginBroadcastMessage).snapshot === "object" &&
    (data as PluginBroadcastMessage).snapshot !== null
  );
}

export async function loadOAuthSession(): Promise<StoredOAuthSession | null> {
  try {
    const raw = await Storage.getItem(OAUTH_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOAuthSession>;
    if (parsed && typeof parsed.accessToken === "string" && parsed.accessToken.trim()) {
      return {
        accessToken: parsed.accessToken.trim(),
        tokenType: typeof parsed.tokenType === "string" ? parsed.tokenType : "bearer",
        scope: typeof parsed.scope === "string" ? parsed.scope : "read write",
        createdAt: typeof parsed.createdAt === "number" ? parsed.createdAt : null,
        obtainedAt: typeof parsed.obtainedAt === "number" ? parsed.obtainedAt : Date.now(),
      };
    }
  } catch {
    // 破損データは無視する
  }
  return null;
}

export async function saveOAuthSession(session: StoredOAuthSession): Promise<void> {
  await Storage.setItem(OAUTH_SESSION_STORAGE_KEY, JSON.stringify(session));
}

export async function clearOAuthSession(): Promise<void> {
  try {
    await Storage.removeItem(OAUTH_SESSION_STORAGE_KEY);
  } catch {
    // 未保存時は無視する
  }
}

export async function loadStoredSnapshot(): Promise<SharedSessionSnapshot | null> {
  try {
    const raw = await Storage.getItem(SNAPSHOT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SharedSessionSnapshot;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.status === "string" &&
      typeof parsed.authState === "string"
    ) {
      return parsed;
    }
  } catch {
    // 破損データは無視する
  }
  return null;
}

export async function saveStoredSnapshot(snapshot: SharedSessionSnapshot): Promise<void> {
  try {
    await Storage.setItem(SNAPSHOT_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // クォータ超過等は無視する
  }
}

export async function loadSeriesPins(): Promise<Record<string, number>> {
  try {
    const raw = await Storage.getItem(SERIES_MAP_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export async function saveSeriesPins(pins: Record<string, number>): Promise<void> {
  try {
    await Storage.setItem(SERIES_MAP_STORAGE_KEY, JSON.stringify(pins));
  } catch {
    // 保存失敗時はメモリ上の状態を維持する
  }
}

export async function loadSavedProgress(): Promise<
  Record<string, { watchedMs: number; thresholdFired: boolean }>
> {
  try {
    const raw = await Storage.getItem(PROGRESS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Record<string, { watchedMs: number; thresholdFired: boolean }>;
  } catch {
    return {};
  }
}

export async function saveProgressMap(
  entries: Record<string, { watchedMs: number; thresholdFired: boolean }>,
): Promise<void> {
  try {
    await Storage.setItem(PROGRESS_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // 保存失敗時は無視する
  }
}
