import { Marin, type State } from "@marin/host";
import { type Activity, activityOf } from "./src/activity.ts";
import { Decoder, encode, Op } from "./src/ipc.ts";

const RETRY_MS = 15_000;
/** Waits for the player to settle (zapping) before telling Discord, which allows few updates. */
const DEBOUNCE_MS = 2000;

let clientId = String(Marin.settings().client_id ?? "").trim();
let handle: number | null = null;
let ready = false;
let decoder = new Decoder();
let wanted: Activity | null = null;
let sent: string | null = null;
let retry: number | null = null;
let debounce: number | null = null;
let nonce = 0;
/** Discord refused the client id; wait for another before trying again. */
let rejected = false;

function connect(): void {
  retry = null;
  if (handle !== null || !clientId) return;
  for (let i = 0; i < 10; i++) {
    try {
      decoder = new Decoder();
      const opened: number = Marin.ipcConnect(`discord-ipc-${i}`, onData, () => onClose(opened));
      handle = opened;
      Marin.ipcWrite(opened, encode(Op.Handshake, { v: 1, client_id: clientId }));
      return;
    } catch {
      // Discord is not on this socket; try the next.
    }
  }
  scheduleRetry();
}

function onData(chunk: Uint8Array): void {
  for (const frame of decoder.push(chunk)) {
    const data = frame.data as { evt?: string; cmd?: string; data?: { message?: string } };
    if (frame.op === Op.Ping && handle !== null) Marin.ipcWrite(handle, encode(Op.Pong, frame.data));
    else if (frame.op === Op.Close) {
      const reason = frame.data as { code?: number; message?: string };
      rejected = reason.code === 4000;
      Marin.notify(`Discord: ${reason.message ?? "接続が閉じられました"}`, "warn");
    } else if (data.evt === "READY") {
      ready = true;
      sent = null;
      send();
    } else if (data.evt === "ERROR") Marin.notify(`Discord: ${data.data?.message}`, "warn");
  }
}

function onClose(closed: number): void {
  if (closed !== handle) return;
  handle = null;
  ready = false;
  scheduleRetry();
}

function scheduleRetry(): void {
  if (retry === null && clientId && !rejected) retry = setTimeout(connect, RETRY_MS);
}

function disconnect(): void {
  const open = handle;
  handle = null;
  ready = false;
  if (open !== null) Marin.ipcClose(open);
}

function send(): void {
  const key = JSON.stringify(wanted);
  if (!ready || handle === null || key === sent) return;
  sent = key;
  // The activity lasts as long as this connection.
  const args = { pid: 0, activity: wanted };
  Marin.ipcWrite(handle, encode(Op.Frame, { cmd: "SET_ACTIVITY", args, nonce: String(++nonce) }));
}

function onState(state: State): void {
  const next = activityOf(state);
  if (JSON.stringify(next) === JSON.stringify(wanted)) return;
  wanted = next;
  if (debounce !== null) clearTimeout(debounce);
  debounce = setTimeout(() => {
    debounce = null;
    send();
  }, DEBOUNCE_MS);
}

Marin.on("settings", (values) => {
  const next = String(values.client_id ?? "").trim();
  if (next === clientId) return;
  clientId = next;
  rejected = false;
  disconnect();
  connect();
});
Marin.on("state", onState);
onState(Marin.state());
connect();
