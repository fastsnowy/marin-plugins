import { Marin, type Program, type Service, type SettingValues, type State } from "@marin/host";
import { AnimatedValue, Easing, host, mount, OffscreenCanvas, signal, Text, View } from "nsh";
import { jikkyoId } from "./src/channels.ts";
import { type Comment, CommentStore } from "./src/comments.ts";
import { KakologSource } from "./src/kakolog.ts";
import { Lanes } from "./src/lanes.ts";
import { LiveSource } from "./src/live.ts";
import { BroadcastClock, Timeline } from "./src/timeline.ts";

Marin.attach(host.params.marin as string);

const TICK_MS = 100;
/** Live comments older than this are forgotten. */
const LIVE_KEEP_MS = 60 * 60_000;

interface Settings {
  visible: boolean;
  channel: string;
  durationMs: number;
  lines: number;
  opacity: number;
  offsetMs: number;
}

function readSettings(values: SettingValues): Settings {
  return {
    visible: values.visible !== false,
    channel: String(values.channel ?? "").trim(),
    durationMs: Number(values.duration ?? 5) * 1000,
    lines: Number(values.lines ?? 12),
    opacity: Number(values.opacity ?? 100) / 100,
    offsetMs: Number(values.offset ?? 0) * 1000,
  };
}

interface Shown {
  id: number;
  comment: Comment;
  top: number;
  left: number;
  width: number;
  fontSize: number;
  /** The flowing comment's position; `null` for a fixed one. */
  x: AnimatedValue | null;
  endsAt: number;
  /** While paused, what was left of its time. */
  remaining: number | null;
}

let settings = readSettings(Marin.settings());
const opacity = signal(settings.opacity);
const size = signal({ width: 0, height: 0 });
const shown = signal<Shown[]>([]);
const clock = new BroadcastClock();
const timeline = new Timeline();
let store = new CommentStore();
let lanes: Lanes | null = null;
let source: { key: string; close(): void; need?(ms: number): void } | null = null;
let paused = false;
let errorShown = false;
let nextId = 0;

const measure = (() => {
  try {
    return new OffscreenCanvas(1, 1).getContext("2d");
  } catch {
    return null;
  }
})();

function textWidth(text: string, fontSize: number): number {
  if (measure) {
    measure.font = `bold ${fontSize}px sans-serif`;
    return measure.measureText(text).width;
  }
  let width = 0;
  for (const char of text) width += char.charCodeAt(0) < 0x2e80 ? fontSize * 0.55 : fontSize;
  return width;
}

function resetLanes(): void {
  const { width } = size();
  lanes = width > 0 ? new Lanes(settings.lines, width, settings.durationMs) : null;
}

function clearShown(): void {
  for (const item of shown()) item.x?.stop();
  shown.set([]);
  resetLanes();
}

function spawn(comment: Comment, now: number): Shown | null {
  const { width: screenWidth, height } = size();
  if (!lanes || height <= 0) return null;
  const laneHeight = height / settings.lines;
  const scale = comment.size === "big" ? 1.25 : comment.size === "small" ? 0.7 : 1;
  const fontSize = Math.max(10, laneHeight * 0.8 * scale);
  const width = Math.ceil(textWidth(comment.text, fontSize)) + 4;
  const lane = lanes.place(comment.position, width, now);
  const flowing = comment.position === "naka";
  const item: Shown = {
    id: nextId++,
    comment,
    top: lane * laneHeight + (laneHeight - fontSize * 1.2) / 2,
    left: flowing ? 0 : Math.max(0, (screenWidth - width) / 2),
    width,
    fontSize,
    x: flowing ? new AnimatedValue(screenWidth) : null,
    endsAt: now + settings.durationMs,
    remaining: null,
  };
  setTimeout(() => item.x?.timing(-width, { duration: settings.durationMs, easing: Easing.linear }), 0);
  return item;
}

/** Tells of a failure once, until comments come again. */
function reportError(message: string): void {
  if (errorShown) return;
  errorShown = true;
  Marin.notify(`ニコニコ実況: ${message}`, "warn");
}

function sourceFor(state: State): { key: string; id: string } | null {
  const live = state.mode === "live";
  if (!live && state.mode !== "recorded" && state.mode !== "file") return null;
  const channel: { name?: string | null; serviceId?: number | null; channelType?: string | null } = live
    ? channelOf(state.service, state.program)
    : {
        name: state.program?.service,
        serviceId: state.program?.serviceId,
        channelType: state.program?.channelType,
      };
  const id = settings.channel || jikkyoId(channel);
  return id ? { key: `${live ? "live" : "log"}:${id}`, id } : null;
}

function channelOf(service: Service | null | undefined, program: Program | null | undefined) {
  return (
    service ?? { name: program?.service, serviceId: program?.serviceId, channelType: program?.channelType }
  );
}

function switchSource(state: State): void {
  const next = sourceFor(state);
  if ((next?.key ?? null) === (source?.key ?? null)) return;
  source?.close();
  source = null;
  store = new CommentStore();
  timeline.clear();
  clearShown();
  if (!next) return;
  errorShown = false;
  const add = (comments: Comment[]) => {
    errorShown = false;
    store.add(comments);
  };
  const created = next.key.startsWith("live:")
    ? new LiveSource(next.id, add, reportError)
    : new KakologSource(next.id, add, reportError);
  source = Object.assign(created, { key: next.key });
}

/** The broadcast time on screen: the stream's TOT, else the programme's start plus the position. */
function broadcastTime(state: State): number | null {
  if (state.broadcastTimeMs != null) return state.broadcastTimeMs;
  const start = state.program?.startAt ? Date.parse(state.program.startAt) : Number.NaN;
  return Number.isFinite(start) && state.positionMs != null ? start + state.positionMs : null;
}

function onState(state: State): void {
  clock.update(broadcastTime(state), state.paused || state.busy, Date.now());
  switchSource(state);
  setPaused(state.paused);
}

function setPaused(next: boolean): void {
  if (next === paused) return;
  paused = next;
  const now = Date.now();
  for (const item of shown()) {
    if (paused) {
      item.remaining = Math.max(0, item.endsAt - now);
      item.x?.stop();
    } else {
      const remaining = item.remaining ?? 0;
      item.endsAt = now + remaining;
      item.remaining = null;
      item.x?.timing(-item.width, { duration: remaining, easing: Easing.linear });
    }
  }
}

function tick(): void {
  const now = Date.now();
  const on = clock.now(now);
  if (on === null || !source) return;
  const at = on - settings.offsetMs;
  source.need?.(at);
  const step = timeline.advance(at);
  if (step === "reset") clearShown();
  let items = paused ? shown() : shown().filter((item) => item.endsAt > now);
  if (step && step !== "reset" && settings.visible) {
    // After a burst, show only as many as the screen can hold.
    const due = store.between(step.from, step.to).slice(-settings.lines * 2);
    items = items.concat(due.flatMap((comment) => spawn(comment, now) ?? []));
  }
  if (items.length !== shown().length || items.some((item, i) => item !== shown()[i])) shown.set(items);
  if (source.key.startsWith("live:")) store.dropBefore(at - LIVE_KEEP_MS);
}

Marin.registerCommand({ id: "toggle", label: "実況コメントの表示切替" }, () =>
  Marin.setSettings({ visible: !settings.visible }),
);
Marin.addButton({ id: "controls", label: "実況コメント", place: "player" }, () =>
  Marin.openPanel("controls"),
);

Marin.on("settings", (values) => {
  const previous = settings;
  settings = readSettings(values);
  opacity.set(settings.opacity);
  if (previous.channel !== settings.channel) switchSource(Marin.state());
  if (!settings.visible || previous.lines !== settings.lines || previous.durationMs !== settings.durationMs) {
    clearShown();
  }
});
Marin.on("state", onState);
onState(Marin.state());
setInterval(tick, TICK_MS);

function App() {
  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        overflow: "hidden",
        pointerEvents: "none",
        opacity: opacity(),
      }}
      onLayout={(event) => {
        const { width, height } = event.bounds.size;
        if (width === size().width && height === size().height) return;
        size.set({ width, height });
        clearShown();
      }}
    >
      <Each of={shown()} key={(item) => item.id}>
        {(item) => (
          <Text
            style={{
              numberOfLines: 1,
              position: "absolute",
              top: item().top,
              left: item().left,
              width: item().width,
              fontSize: item().fontSize,
              fontWeight: "bold",
              color: item().comment.color,
              textShadow: [{ x: 0, y: 0, blur: 3, color: "#000000" }],
              transform: item().x ? [{ translateX: item().x as AnimatedValue }] : undefined,
            }}
          >
            {item().comment.text}
          </Text>
        )}
      </Each>
    </View>
  );
}

mount(App);
