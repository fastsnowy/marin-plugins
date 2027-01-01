import { type Comment, parseChat, type RawChat } from "./comments";

const ORIGIN = "https://jikkyo.tsukumijima.net/api/kakolog";
const CHUNK_MS = 5 * 60_000;
const RETRY_MS = 30_000;
/** The API gathers comments every five minutes, so a chunk this recent may still grow. */
const SETTLE_MS = 10 * 60_000;
const REFRESH_MS = 2 * 60_000;

/** Fetches a channel's past comments from the kakolog API in five-minute chunks, as playback needs them. */
export class KakologSource {
  /** When each chunk may be fetched (again), Unix ms; `Infinity` once it is complete or on its way. */
  private nextFetch = new Map<number, number>();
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
    const now = Date.now();
    if (chunk * CHUNK_MS > now || now < (this.nextFetch.get(chunk) ?? 0)) return;
    this.nextFetch.set(chunk, Number.POSITIVE_INFINITY);
    const start = (chunk * CHUNK_MS) / 1000;
    const url = `${ORIGIN}/${this.jikkyoId}?starttime=${start}&endtime=${start + CHUNK_MS / 1000}&format=json`;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { packet?: { chat?: RawChat }[]; error?: string };
      if (body.error) throw new Error(body.error);
      if (this.closed) return;
      if ((chunk + 1) * CHUNK_MS > now - SETTLE_MS) this.nextFetch.set(chunk, now + REFRESH_MS);
      const comments = (body.packet ?? []).flatMap((p) => {
        const comment = p.chat ? parseChat(p.chat) : null;
        return comment ? [comment] : [];
      });
      this.onComments(comments);
    } catch (error) {
      if (this.closed) return;
      this.nextFetch.set(chunk, Date.now() + RETRY_MS);
      this.onError(`過去ログを取得できません (${this.jikkyoId}): ${error}`);
    }
  }
}
