/** A jump larger than this, or any step back, is a seek. */
const SEEK_MS = 5000;

/** Turns the broadcast time on screen, read now and then, into the stretches whose comments are due. */
export class Timeline {
  private cursor: number | null = null;

  /**
   * Moves to `nowMs`. Returns the stretch `(from, to]` passed since the last call, or `reset` when
   * playback jumped (a seek, a tune) and the comments on screen no longer belong.
   */
  advance(nowMs: number): { from: number; to: number } | "reset" | null {
    const cursor = this.cursor;
    this.cursor = nowMs;
    if (cursor === null || nowMs < cursor - 500 || nowMs - cursor > SEEK_MS) return "reset";
    if (nowMs <= cursor) {
      this.cursor = cursor;
      return null;
    }
    return { from: cursor, to: nowMs };
  }

  clear(): void {
    this.cursor = null;
  }
}

/** Follows the broadcast time on screen between the player's reports of it. */
export class BroadcastClock {
  private sample: { broadcastMs: number; atMs: number; paused: boolean } | null = null;

  update(broadcastMs: number | null, paused: boolean, atMs: number): void {
    this.sample = broadcastMs === null ? null : { broadcastMs, atMs, paused };
  }

  now(atMs: number): number | null {
    const sample = this.sample;
    if (!sample) return null;
    return sample.paused ? sample.broadcastMs : sample.broadcastMs + (atMs - sample.atMs);
  }
}

/** A clock that stands still while playback is paused, as the comments on screen do. */
export class ScreenClock {
  private pausedAt: number | null = null;
  private pausedMs = 0;

  /** Returns whether this changed anything. */
  setPaused(paused: boolean, atMs: number): boolean {
    if (paused === (this.pausedAt !== null)) return false;
    if (this.pausedAt !== null) this.pausedMs += atMs - this.pausedAt;
    this.pausedAt = paused ? atMs : null;
    return true;
  }

  now(atMs: number): number {
    return (this.pausedAt ?? atMs) - this.pausedMs;
  }
}
