export type Position = "naka" | "ue" | "shita";
export type Size = "big" | "medium" | "small";

export interface Comment {
  key: string;
  /** When it was posted, Unix ms. */
  atMs: number;
  text: string;
  color: string;
  position: Position;
  size: Size;
}

/** A `chat` of NX-Jikkyo's comment WebSocket or of the kakolog API (numbers may come as strings). */
export interface RawChat {
  thread?: string | number;
  no?: string | number;
  date?: string | number;
  date_usec?: string | number;
  mail?: string;
  content?: string;
  deleted?: string | number;
}

const COLORS: Record<string, string> = {
  white: "#FFFFFF",
  red: "#FF0000",
  pink: "#FF8080",
  orange: "#FFC000",
  yellow: "#FFFF00",
  green: "#00FF00",
  cyan: "#00FFFF",
  blue: "#0000FF",
  purple: "#C000FF",
  black: "#000000",
  white2: "#CCCC99",
  niconicowhite: "#CCCC99",
  red2: "#CC0033",
  truered: "#CC0033",
  pink2: "#FF33CC",
  orange2: "#FF6600",
  passionorange: "#FF6600",
  yellow2: "#999900",
  madyellow: "#999900",
  green2: "#00CC66",
  elementalgreen: "#00CC66",
  cyan2: "#00CCCC",
  blue2: "#3399FF",
  marineblue: "#3399FF",
  purple2: "#6633CC",
  nobleviolet: "#6633CC",
  black2: "#666666",
};

export function parseChat(chat: RawChat): Comment | null {
  const text = chat.content?.trim();
  if (!text || text.startsWith("/") || Number(chat.deleted ?? 0) > 0) return null;
  const seconds = Number(chat.date);
  if (!Number.isFinite(seconds)) return null;
  const atMs = seconds * 1000 + Math.floor(Number(chat.date_usec ?? 0) / 1000);
  let color = COLORS.white;
  let position: Position = "naka";
  let size: Size = "medium";
  for (const command of (chat.mail ?? "").toLowerCase().split(/\s+/)) {
    if (command === "ue" || command === "shita" || command === "naka") position = command;
    else if (command === "big" || command === "small" || command === "medium") size = command;
    else if (COLORS[command]) color = COLORS[command];
    else if (/^#[0-9a-f]{6}$/.test(command)) color = command.toUpperCase();
  }
  return { key: `${chat.thread ?? ""}:${chat.no ?? atMs}`, atMs, text, color, position, size };
}

/** A comment that arrives up to this long after its moment is still shown. */
const LATE_MS = 1000;

/** Comments in time order, without duplicates. */
export class CommentStore {
  private items: Comment[] = [];
  /** Added since the last `takeDue`. */
  private fresh: Comment[] = [];
  private keys = new Set<string>();

  add(comments: Iterable<Comment>): void {
    let added = false;
    for (const comment of comments) {
      if (this.keys.has(comment.key)) continue;
      this.keys.add(comment.key);
      this.items.push(comment);
      this.fresh.push(comment);
      added = true;
    }
    if (added) this.items.sort((a, b) => a.atMs - b.atMs);
  }

  /** The comments posted in `(fromMs, toMs]`, after those of just before it that arrived since the last call. */
  takeDue(fromMs: number, toMs: number): Comment[] {
    const late = this.fresh.filter((c) => c.atMs <= fromMs && c.atMs > fromMs - LATE_MS);
    this.fresh = [];
    return [...late, ...this.items.slice(this.indexAfter(fromMs), this.indexAfter(toMs))];
  }

  /** Forgets the comments posted before `ms`. */
  dropBefore(ms: number): void {
    const index = this.indexAfter(ms - 1);
    for (const comment of this.items.slice(0, index)) this.keys.delete(comment.key);
    this.items = this.items.slice(index);
  }

  /** The index of the first comment posted after `ms`. */
  private indexAfter(ms: number): number {
    let low = 0;
    let high = this.items.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.items[mid].atMs <= ms) low = mid + 1;
      else high = mid;
    }
    return low;
  }
}
