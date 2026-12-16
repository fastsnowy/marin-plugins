import { type Comment, parseChat, type RawChat } from "./comments.ts";

const ORIGIN = "https://jikkyo.tsukumijima.net/api/kakolog";
const CHUNK_MS = 5 * 60_000;
const RETRY_MS = 30_000;

/** Fetches a channel's past comments from the kakolog API in five-minute chunks, as playback needs them. */
export class KakologSource {
  private done = new Set<number>();
  private failedAt = new Map<number, number>();
  private pending = new Set<number>();
  private closed = false;
  private jikkyoId: string;
  private onComments: (comments: Comment[]) => void;
  private onError: (message: string) => void;

  constructor(
    jikkyoId: string,
    onComments: (comments: Comment[]) => void,
    onError: (message: string) => void,
  ) {
    this.jikkyoId = jikkyoId;
    this.onComments = onComments;
    this.onError = onError;
  }

  close(): void {
    this.closed = true;
  }

  /** Makes sure the comments around `ms` (its chunk and the next) are fetched or on their way. */
  need(ms: number): void {
    const chunk = Math.floor(ms / CHUNK_MS);
    this.fetch(chunk);
    this.fetch(chunk + 1);
  }

  private async fetch(chunk: number): Promise<void> {
    if (this.done.has(chunk) || this.pending.has(chunk)) return;
    if (Date.now() - (this.failedAt.get(chunk) ?? 0) < RETRY_MS) return;
    this.pending.add(chunk);
    const start = (chunk * CHUNK_MS) / 1000;
    const url = `${ORIGIN}/${this.jikkyoId}?starttime=${start}&endtime=${start + CHUNK_MS / 1000}&format=json`;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { packet?: { chat?: RawChat }[]; error?: string };
      if (body.error) throw new Error(body.error);
      if (this.closed) return;
      this.done.add(chunk);
      const comments = (body.packet ?? []).flatMap((p) => {
        const comment = p.chat ? parseChat(p.chat) : null;
        return comment ? [comment] : [];
      });
      this.onComments(comments);
    } catch (error) {
      this.failedAt.set(chunk, Date.now());
      this.onError(`${this.jikkyoId} ${start}: ${error}`);
    } finally {
      this.pending.delete(chunk);
    }
  }
}
