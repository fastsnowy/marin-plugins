import type { State } from "@marin/host";

/** 1回の状態更新で加算する最大実時間（スリープ復帰・イベント遅延時の異常加算を防ぐ） */
export const MAX_TICK_DELTA_MS = 5_000;

/** メディア時刻が変化しないままこの時間を超えた場合、バッファリング停止とみなして加算を止める */
export const STALL_TIMEOUT_MS = 4_500;

export function computeSessionKey(state: State): string | null {
  if (state.mode === "idle" || state.failed) return null;

  const p = state.program;
  if (p && p.networkId != null && p.serviceId != null && p.eventId != null) {
    return `epg:${p.networkId}:${p.serviceId}:${p.eventId}:${p.startAt ?? ""}`;
  }
  if (state.source && state.source.trim()) {
    const progPart = p?.name ? `:${p.name.trim()}` : "";
    return `src:${state.mode}:${state.source.trim()}${progPart}`;
  }
  const ch = state.service ? `${state.service.networkId}:${state.service.serviceId}` : "";
  const title = (p?.name || state.title || "").trim();
  if (!title && !ch) return null;
  return `live:${state.mode}:${ch}:${title}:${p?.startAt ?? ""}`;
}

export function resolveTargetDurationMs(state: State): number | null {
  if (state.mode === "recorded" || state.mode === "file") {
    if (typeof state.durationMs === "number" && Number.isFinite(state.durationMs) && state.durationMs > 0) {
      return state.durationMs;
    }
    if (
      typeof state.program?.durationMs === "number" &&
      Number.isFinite(state.program.durationMs) &&
      state.program.durationMs > 0
    ) {
      return state.program.durationMs;
    }
    return null;
  }

  if (state.mode === "live") {
    if (
      typeof state.program?.durationMs === "number" &&
      Number.isFinite(state.program.durationMs) &&
      state.program.durationMs > 0
    ) {
      return state.program.durationMs;
    }
    if (typeof state.durationMs === "number" && Number.isFinite(state.durationMs) && state.durationMs > 0) {
      return state.durationMs;
    }
  }
  return null;
}

function readMediaClockMs(state: State): number | null {
  if (typeof state.positionMs === "number" && Number.isFinite(state.positionMs)) {
    return state.positionMs;
  }
  if (state.timeshift && typeof state.timeshift.atMs === "number" && Number.isFinite(state.timeshift.atMs)) {
    return state.timeshift.atMs;
  }
  if (typeof state.broadcastTimeMs === "number" && Number.isFinite(state.broadcastTimeMs)) {
    return state.broadcastTimeMs;
  }
  return null;
}

export interface WatchProgressSnapshot {
  sessionKey: string | null;
  watchedMs: number;
  durationMs: number | null;
  progressPercent: number;
  isPlaying: boolean;
  thresholdReached: boolean;
  justReachedThreshold: boolean;
  sessionChanged: boolean;
}

export class WatchTracker {
  private sessionKey: string | null = null;
  private watchedMs = 0;
  private durationMs: number | null = null;
  private thresholdFired = false;

  private lastTickAtMs: number | null = null;
  private lastIsPlaying = false;
  private lastMediaClockMs: number | null = null;
  private lastMediaAdvanceAtMs: number | null = null;

  private savedProgressBySession = new Map<string, { watchedMs: number; thresholdFired: boolean }>();

  public restoreSavedProgress(entries: Record<string, { watchedMs: number; thresholdFired?: boolean }>): void {
    for (const [k, v] of Object.entries(entries)) {
      if (v && typeof v.watchedMs === "number" && v.watchedMs >= 0) {
        this.savedProgressBySession.set(k, {
          watchedMs: v.watchedMs,
          thresholdFired: Boolean(v.thresholdFired),
        });
      }
    }
    if (this.sessionKey) {
      const saved = this.savedProgressBySession.get(this.sessionKey);
      if (saved && saved.watchedMs > this.watchedMs) {
        this.watchedMs = saved.watchedMs;
        this.thresholdFired = this.thresholdFired || saved.thresholdFired;
      }
    }
  }

  public exportSavedProgress(maxEntries = 40): Record<string, { watchedMs: number; thresholdFired: boolean }> {
    const entries = [...this.savedProgressBySession.entries()].slice(-maxEntries);
    const out: Record<string, { watchedMs: number; thresholdFired: boolean }> = {};
    for (const [k, v] of entries) {
      out[k] = v;
    }
    return out;
  }

  public resetCurrentSession(): void {
    if (this.sessionKey) {
      this.savedProgressBySession.delete(this.sessionKey);
    }
    this.watchedMs = 0;
    this.thresholdFired = false;
  }

  public markThresholdHandled(): void {
    this.thresholdFired = true;
    if (this.sessionKey) {
      this.savedProgressBySession.set(this.sessionKey, {
        watchedMs: this.watchedMs,
        thresholdFired: true,
      });
    }
  }

  public getCurrentKey(): string | null {
    return this.sessionKey;
  }

  public update(state: State, thresholdPercent: number, nowMs: number, eligible = true): WatchProgressSnapshot {
    const nextKey = eligible ? computeSessionKey(state) : null;
    const sessionChanged = nextKey !== this.sessionKey;

    if (sessionChanged) {
      if (this.sessionKey) {
        this.savedProgressBySession.set(this.sessionKey, {
          watchedMs: this.watchedMs,
          thresholdFired: this.thresholdFired,
        });
      }
      this.sessionKey = nextKey;
      const restored = nextKey ? this.savedProgressBySession.get(nextKey) : undefined;
      this.watchedMs = restored?.watchedMs ?? 0;
      this.thresholdFired = restored?.thresholdFired ?? false;
      this.durationMs = nextKey ? resolveTargetDurationMs(state) : null;
      this.lastTickAtMs = nowMs;
      this.lastIsPlaying = Boolean(
        nextKey && state.mode !== "idle" && !state.paused && !state.busy && !state.failed,
      );
      this.lastMediaClockMs = nextKey ? readMediaClockMs(state) : null;
      this.lastMediaAdvanceAtMs = nowMs;

      const progressPercent = this.computePercent();
      const reached = this.durationMs !== null && progressPercent >= thresholdPercent;
      const justReached = reached && !this.thresholdFired;
      if (justReached) {
        this.thresholdFired = true;
      }
      return {
        sessionKey: this.sessionKey,
        watchedMs: this.watchedMs,
        durationMs: this.durationMs,
        progressPercent,
        isPlaying: this.lastIsPlaying,
        thresholdReached: reached,
        justReachedThreshold: justReached,
        sessionChanged: true,
      };
    }

    if (!this.sessionKey) {
      return {
        sessionKey: null,
        watchedMs: 0,
        durationMs: null,
        progressPercent: 0,
        isPlaying: false,
        thresholdReached: false,
        justReachedThreshold: false,
        sessionChanged: false,
      };
    }

    const nextDuration = resolveTargetDurationMs(state);
    if (nextDuration !== null) {
      this.durationMs = nextDuration;
    }

    const isPlaying = state.mode !== "idle" && !state.paused && !state.busy && !state.failed;
    const mediaClock = readMediaClockMs(state);

    if (mediaClock !== null) {
      if (this.lastMediaClockMs === null || mediaClock !== this.lastMediaClockMs) {
        this.lastMediaClockMs = mediaClock;
        this.lastMediaAdvanceAtMs = nowMs;
      }
    }

    if (this.lastIsPlaying && !state.failed && this.lastTickAtMs !== null) {
      const rawDelta = nowMs - this.lastTickAtMs;
      const stalled =
        mediaClock !== null &&
        this.lastMediaAdvanceAtMs !== null &&
        nowMs - this.lastMediaAdvanceAtMs > STALL_TIMEOUT_MS;

      if (rawDelta > 0 && !stalled) {
        this.watchedMs += Math.min(rawDelta, MAX_TICK_DELTA_MS);
      }
    }

    this.lastTickAtMs = nowMs;
    this.lastIsPlaying = isPlaying;

    this.savedProgressBySession.set(this.sessionKey, {
      watchedMs: this.watchedMs,
      thresholdFired: this.thresholdFired,
    });

    const progressPercent = this.computePercent();
    const reached = this.durationMs !== null && progressPercent >= thresholdPercent;
    const justReached = reached && !this.thresholdFired;
    if (justReached) {
      this.thresholdFired = true;
      this.savedProgressBySession.set(this.sessionKey, {
        watchedMs: this.watchedMs,
        thresholdFired: true,
      });
    }

    return {
      sessionKey: this.sessionKey,
      watchedMs: this.watchedMs,
      durationMs: this.durationMs,
      progressPercent,
      isPlaying,
      thresholdReached: reached,
      justReachedThreshold: justReached,
      sessionChanged: false,
    };
  }

  public evaluateThreshold(thresholdPercent: number): {
    progressPercent: number;
    thresholdReached: boolean;
    justReachedThreshold: boolean;
  } {
    const progressPercent = this.computePercent();
    const reached = this.sessionKey !== null && this.durationMs !== null && progressPercent >= thresholdPercent;
    const justReached = reached && !this.thresholdFired;
    if (justReached && this.sessionKey) {
      this.thresholdFired = true;
      this.savedProgressBySession.set(this.sessionKey, {
        watchedMs: this.watchedMs,
        thresholdFired: true,
      });
    }
    return {
      progressPercent,
      thresholdReached: reached,
      justReachedThreshold: justReached,
    };
  }

  private computePercent(): number {
    if (!this.durationMs || this.durationMs <= 0) return 0;
    return Math.min(100, (this.watchedMs / this.durationMs) * 100);
  }
}

export function formatDurationClock(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return "--:--";
  const totalSec = Math.floor(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
