import type { Position } from "./comments.ts";

interface Placed {
  startMs: number;
  width: number;
}

/**
 * Picks the line each comment shows on so flowing comments do not overlap: one that a new comment
 * can enter without catching the last one on it before that one leaves the screen. When every line
 * is taken, the one that frees soonest.
 */
export class Lanes {
  private count: number;
  private screenWidth: number;
  private durationMs: number;
  private flowing: (Placed | null)[];
  private fixedUntil: number[];

  constructor(count: number, screenWidth: number, durationMs: number) {
    this.count = count;
    this.screenWidth = screenWidth;
    this.durationMs = durationMs;
    this.flowing = new Array(count).fill(null);
    this.fixedUntil = new Array(count).fill(0);
  }

  place(position: Position, width: number, nowMs: number): number {
    return position === "naka" ? this.placeFlowing(width, nowMs) : this.placeFixed(position, nowMs);
  }

  private placeFlowing(width: number, nowMs: number): number {
    let best = 0;
    let bestWait = Number.POSITIVE_INFINITY;
    for (let lane = 0; lane < this.count; lane++) {
      const wait = this.waitFor(this.flowing[lane], width, nowMs);
      if (wait <= 0) {
        best = lane;
        bestWait = 0;
        break;
      }
      if (wait < bestWait) {
        best = lane;
        bestWait = wait;
      }
    }
    this.flowing[best] = { startMs: nowMs, width };
    return best;
  }

  /** How long a comment `width` wide must wait to follow `last` without touching it. */
  private waitFor(last: Placed | null, width: number, nowMs: number): number {
    if (!last) return 0;
    const elapsed = nowMs - last.startMs;
    const lastSpeed = (this.screenWidth + last.width) / this.durationMs;
    const speed = (this.screenWidth + width) / this.durationMs;
    // Its tail must have entered the screen, and the new one must not reach the left edge before it leaves.
    const entered = last.width / lastSpeed - elapsed;
    const caught = this.durationMs - elapsed - this.screenWidth / speed;
    return Math.max(entered, caught);
  }

  private placeFixed(position: Position, nowMs: number): number {
    const order = Array.from({ length: this.count }, (_, i) => (position === "ue" ? i : this.count - 1 - i));
    const lane = order.find((i) => this.fixedUntil[i] <= nowMs) ?? order[0];
    this.fixedUntil[lane] = nowMs + this.durationMs;
    return lane;
  }
}
