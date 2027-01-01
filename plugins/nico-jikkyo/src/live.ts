import { connect, type WebSocketConnection } from "websocket";
import { type Comment, parseChat, type RawChat } from "./comments";

const ORIGIN = "wss://nx-jikkyo.tsukumijima.net/api/v1/channels";
/** How many earlier comments to take on connecting, for watching a little behind live. */
const BACKLOG = 1000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Receives a channel's comments from NX-Jikkyo as they are posted, reconnecting until closed. */
export class LiveSource {
  private sockets = new Set<WebSocketConnection>();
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
    this.run();
  }

  close(): void {
    this.closed = true;
    this.closeSockets();
  }

  private closeSockets(): void {
    for (const socket of this.sockets) socket.close().catch(() => {});
  }

  private async run(): Promise<void> {
    let failures = 0;
    while (!this.closed) {
      try {
        if (await this.watch()) failures = 0;
      } catch (error) {
        if (!this.closed) this.onError(`NX-Jikkyo に接続できません (${this.jikkyoId}): ${error}`);
      }
      if (!this.closed) await sleep(Math.min(60_000, 2000 * 2 ** failures++));
    }
  }

  private async open(url: string): Promise<WebSocketConnection> {
    const socket = await connect(url);
    this.sockets.add(socket);
    if (this.closed) socket.close().catch(() => {});
    return socket;
  }

  /** One viewing session; resolves whether comments came, once the server ends it. */
  private async watch(): Promise<boolean> {
    const watch = await this.open(`${ORIGIN}/${this.jikkyoId}/ws/watch`);
    const send = (message: unknown) => watch.write(JSON.stringify(message)).catch(() => {});
    let keepSeat: ReturnType<typeof setInterval> | null = null;
    let comments: Promise<boolean> | null = null;
    try {
      await send({ type: "startWatching", data: { reconnect: false } });
      for (let data = await watch.read(); data !== null; data = await watch.read()) {
        const message = JSON.parse(String(data)) as { type: string; data?: Record<string, unknown> };
        if (message.type === "ping") send({ type: "pong" });
        else if (message.type === "seat") {
          if (keepSeat !== null) clearInterval(keepSeat);
          const seconds = Number(message.data?.keepIntervalSec ?? 30);
          keepSeat = setInterval(() => send({ type: "keepSeat" }), seconds * 1000);
        } else if (message.type === "room" && !comments) {
          const room = message.data as {
            messageServer: { uri: string };
            threadId: string;
            yourPostKey?: string;
          };
          comments = this.receive(room.messageServer.uri, room.threadId, room.yourPostKey ?? "")
            .catch(() => false)
            .finally(() => watch.close().catch(() => {}));
        } else if (message.type === "disconnect" || message.type === "reconnect") break;
      }
    } finally {
      if (keepSeat !== null) clearInterval(keepSeat);
      this.closeSockets();
      this.sockets.delete(watch);
    }
    return comments ? await comments : false;
  }

  /** Reads the thread's comments until the connection ends; resolves whether any came. */
  private async receive(uri: string, thread: string, threadkey: string): Promise<boolean> {
    const socket = await this.open(uri);
    let received = false;
    try {
      await socket.write(
        JSON.stringify([
          { ping: { content: "rs:0" } },
          { ping: { content: "ps:0" } },
          {
            thread: {
              version: "20061206",
              thread,
              threadkey,
              user_id: "",
              res_from: -BACKLOG,
              with_global: 1,
            },
          },
          { ping: { content: "pf:0" } },
          { ping: { content: "rf:0" } },
        ]),
      );
      for (let data = await socket.read(); data !== null; data = await socket.read()) {
        const message = JSON.parse(String(data)) as { chat?: RawChat };
        const comment = message.chat ? parseChat(message.chat) : null;
        if (comment) {
          received = true;
          this.onComments([comment]);
        }
      }
    } finally {
      await socket.close().catch(() => {});
      this.sockets.delete(socket);
    }
    return received;
  }
}
