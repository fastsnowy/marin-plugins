import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "websocket") {
      const source = "export const connect = (url) => globalThis.__mockConnect(url);";
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    if (specifier.startsWith("./") && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(candidate)) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  },
});

const { jikkyoId } = await import("../plugins/nico-jikkyo/src/channels.ts");
const { CommentStore, parseChat } = await import("../plugins/nico-jikkyo/src/comments.ts");
const { KakologSource } = await import("../plugins/nico-jikkyo/src/kakolog.ts");
const { Lanes } = await import("../plugins/nico-jikkyo/src/lanes.ts");
const { LiveSource } = await import("../plugins/nico-jikkyo/src/live.ts");
const { BroadcastClock, ScreenClock, Timeline } = await import("../plugins/nico-jikkyo/src/timeline.ts");

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("channels", () => {
  it("maps live services by their ids, whatever the region", () => {
    const cases = [
      [32736, 1024, "jk1"],
      [32736, 1025, "jk1"],
      [32391, 23608, "jk9"],
      [32391, 23610, "jk9"],
      [32039, 30752, "jk6"],
      [4, 211, "jk211"],
      [4, 152, "jk151"],
      [7, 333, "jk333"],
      [11, 101, "jk103"],
      [11, 141, "jk141"],
    ];
    for (const [networkId, serviceId, id] of cases) {
      assert.equal(jikkyoId({ networkId, serviceId }), id, `${networkId}:${serviceId}`);
    }
  });

  it("maps recordings by their station's full-width name", () => {
    const cases = [
      ["ＮＨＫ総合１・東京", "jk1"],
      ["ＮＨＫＥテレ１東京", "jk2"],
      ["日テレ１", "jk4"],
      ["読売テレビ", "jk4"],
      ["テレビ朝日", "jk5"],
      ["ＴＢＳ１", "jk6"],
      ["テレ東", "jk7"],
      ["フジテレビ", "jk8"],
      ["ＴＯＫＹＯ　ＭＸ１", "jk9"],
      ["テレ玉１", "jk10"],
      ["ｔｖｋ１", "jk11"],
      ["チバテレ１", "jk12"],
      ["ＮＨＫＢＳ", "jk101"],
      ["ＮＨＫ　ＢＳプレミアム４Ｋ", "jk103"],
      ["ＢＳ日テレ", "jk141"],
      ["ＢＳ－ＴＢＳ", "jk161"],
      ["ＢＳ１１イレブン", "jk211"],
      ["ＢＳ１０スターチャンネル", "jk201"],
      ["ＢＳ１０", "jk200"],
      ["ＡＴ－Ｘ", "jk333"],
    ];
    for (const [name, id] of cases) assert.equal(jikkyoId({ name }), id, name);
  });

  it("gives null for channels without a jikkyo", () => {
    assert.equal(jikkyoId({ name: "Ｊ：ＣＯＭテレビ" }), null);
    assert.equal(jikkyoId({ name: "ＴＢＳチャンネル１" }), null);
    assert.equal(jikkyoId({ name: "ＴＢＳチャンネル１", networkId: 7, serviceId: 296 }), null);
    assert.equal(jikkyoId({ name: "グリーンチャンネル", networkId: 4, serviceId: 234 }), null);
    assert.equal(jikkyoId({}), null);
  });
});

describe("comments", () => {
  const at = (no, atMs) =>
    parseChat({
      thread: "t",
      no,
      date: Math.floor(atMs / 1000),
      date_usec: (atMs % 1000) * 1000,
      content: no,
    });
  const texts = (comments) => comments.map((c) => c.text);

  it("reads the time, text and commands of a chat", () => {
    assert.deepEqual(
      parseChat({
        thread: "lv1",
        no: "4672",
        date: "1797261234",
        date_usec: "333749",
        mail: "184 shita red big",
        content: "語るおじさん",
      }),
      {
        key: "lv1:4672",
        atMs: 1797261234333,
        text: "語るおじさん",
        color: "#FF0000",
        position: "shita",
        size: "big",
      },
    );
  });

  it("defaults to a white, medium, flowing comment and takes #rrggbb colors", () => {
    const plain = parseChat({ thread: 1, no: 2, date: 10, content: "www" });
    assert.deepEqual([plain.color, plain.position, plain.size], ["#FFFFFF", "naka", "medium"]);
    assert.equal(parseChat({ date: 10, mail: "#00ff88", content: "a" }).color, "#00FF88");
  });

  it("drops operator commands, deleted, empty and undated comments", () => {
    assert.equal(parseChat({ date: 1, content: "/disconnect" }), null);
    assert.equal(parseChat({ date: 1, content: "x", deleted: 1 }), null);
    assert.equal(parseChat({ date: 1, content: "  " }), null);
    assert.equal(parseChat({ content: "no date" }), null);
  });

  it("hands out the comments of a stretch in time order without duplicates", () => {
    const store = new CommentStore();
    store.add([at("c", 13_000), at("a", 11_000)]);
    store.add([at("b", 12_000), at("a", 11_000)]);
    assert.deepEqual(texts(store.takeDue(10_000, 11_000)), ["a"]);
    assert.deepEqual(texts(store.takeDue(11_000, 13_000)), ["b", "c"]);
  });

  it("hands out once a comment that arrives just after its moment, but not an old one", () => {
    const store = new CommentStore();
    store.takeDue(99_000, 100_000);
    store.add([at("late", 99_800), at("old", 95_000)]);
    assert.deepEqual(texts(store.takeDue(100_000, 100_100)), ["late"]);
    assert.deepEqual(texts(store.takeDue(100_100, 100_200)), []);
  });

  it("forgets old comments", () => {
    const store = new CommentStore();
    store.add([at("a", 1000), at("b", 2000)]);
    store.dropBefore(2000);
    assert.deepEqual(texts(store.takeDue(0, 5000)), ["b"]);
  });
});

describe("lanes", () => {
  it("puts comments posted together on different lines", () => {
    const lanes = new Lanes(3, 1000, 5000);
    assert.deepEqual(
      [0, 1, 2].map(() => lanes.place("naka", 200, 0)),
      [0, 1, 2],
    );
  });

  it("reuses a line once the last comment on it is clear", () => {
    const lanes = new Lanes(2, 1000, 5000);
    lanes.place("naka", 200, 0);
    lanes.place("naka", 200, 0);
    assert.equal(lanes.place("naka", 200, 2000), 0);
  });

  it("does not let a long comment catch up with a short one", () => {
    const lanes = new Lanes(2, 1000, 5000);
    lanes.place("naka", 100, 0);
    assert.equal(lanes.place("naka", 1000, 1000), 1);
  });

  it("stacks fixed comments from the top (ue) and the bottom (shita)", () => {
    const lanes = new Lanes(4, 1000, 3000);
    assert.equal(lanes.place("ue", 100, 0), 0);
    assert.equal(lanes.place("ue", 100, 0), 1);
    assert.equal(lanes.place("shita", 100, 0), 3);
    assert.equal(lanes.place("ue", 100, 3000), 0);
  });
});

describe("timeline", () => {
  it("hands out consecutive stretches as playback moves on", () => {
    const timeline = new Timeline();
    assert.equal(timeline.advance(10_000), "reset");
    assert.deepEqual(timeline.advance(10_100), { from: 10_000, to: 10_100 });
    assert.equal(timeline.advance(10_100), null);
  });

  it("treats a jump forward or back as a seek", () => {
    const timeline = new Timeline();
    timeline.advance(10_000);
    assert.equal(timeline.advance(60_000), "reset");
    assert.equal(timeline.advance(30_000), "reset");
    assert.deepEqual(timeline.advance(30_100), { from: 30_000, to: 30_100 });
  });

  it("runs the clock on between reports and stops it while paused", () => {
    const clock = new BroadcastClock();
    assert.equal(clock.now(0), null);
    clock.update(1_000_000, false, 500);
    assert.equal(clock.now(800), 1_000_300);
    clock.update(1_000_300, true, 800);
    assert.equal(clock.now(5_000), 1_000_300);
  });

  it("keeps a line taken over a pause, as its comment stands still", () => {
    const clock = new ScreenClock();
    const lanes = new Lanes(2, 1000, 5000);
    lanes.place("naka", 200, clock.now(0));
    clock.setPaused(true, 100);
    assert.equal(clock.now(9_000), 100);
    clock.setPaused(false, 10_000);
    assert.equal(lanes.place("naka", 200, clock.now(10_100)), 1);
    assert.equal(lanes.place("naka", 200, clock.now(12_000)), 0);
  });
});

describe("kakolog", () => {
  const CHUNK_MS = 5 * 60_000;

  async function run(t, respond, steps) {
    const requests = [];
    const comments = [];
    const errors = [];
    t.mock.method(globalThis, "fetch", async (url) => {
      requests.push(Number(new URL(url).searchParams.get("starttime")) * 1000);
      return respond();
    });
    const source = new KakologSource(
      "jk1",
      (added) => comments.push(...added),
      (message) => errors.push(message),
    );
    await steps(source, requests);
    return { requests, comments, errors };
  }

  const packet = () => Response.json({ packet: [{ chat: { date: "1", content: "a" } }] });

  it("fetches the chunk played and the next one, once each", async (t) => {
    const at = 1_700_000_100_000;
    const { requests, comments } = await run(t, packet, async (source) => {
      source.need(at);
      source.need(at);
      await settle();
      source.need(at + 1000);
      await settle();
    });
    const start = Math.floor(at / CHUNK_MS) * CHUNK_MS;
    assert.deepEqual(requests, [start, start + CHUNK_MS]);
    assert.equal(comments.length, 2);
  });

  it("does not ask for the future, and asks again for a chunk still filling up", async (t) => {
    const now = 1_700_000_100_000;
    t.mock.timers.enable({ apis: ["Date"], now });
    const start = Math.floor(now / CHUNK_MS) * CHUNK_MS;
    const { requests } = await run(t, packet, async (source) => {
      source.need(now);
      await settle();
      source.need(now);
      t.mock.timers.setTime(now + 2 * 60_000);
      source.need(now);
      await settle();
    });
    assert.deepEqual(requests, [start, start]);
  });

  it("reports a failure and tries again later", async (t) => {
    const now = 1_700_000_100_000;
    t.mock.timers.enable({ apis: ["Date"], now });
    const at = now - 3600_000;
    const { requests, errors } = await run(
      t,
      () => new Response("", { status: 503 }),
      async (source) => {
        source.need(at);
        await settle();
        source.need(at);
        t.mock.timers.setTime(now + 30_000);
        source.need(at);
        await settle();
      },
    );
    assert.equal(requests.length, 4);
    assert.match(errors[0], /503/);
  });
});

describe("live", () => {
  /** A connection whose messages the test sends; it ends when either side closes it. */
  function socket() {
    const queue = [];
    let wake = () => {};
    return {
      written: [],
      closed: false,
      send(message) {
        queue.push(JSON.stringify(message));
        wake();
      },
      async write(data) {
        this.written.push(JSON.parse(data));
      },
      async read() {
        while (queue.length === 0 && !this.closed) await new Promise((resolve) => (wake = resolve));
        return queue.shift() ?? null;
      },
      async close() {
        this.closed = true;
        wake();
      },
    };
  }

  it("receives the room's comments, and leaves both connections when the broadcast ends", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const watch = socket();
    const room = socket();
    globalThis.__mockConnect = async (url) => (url.endsWith("/jk1/ws/watch") ? watch : room);
    const received = [];
    const source = new LiveSource("jk1", (comments) => received.push(...comments), assert.fail);
    await settle();
    watch.send({ type: "ping" });
    watch.send({ type: "room", data: { messageServer: { uri: "wss://room" }, threadId: "7" } });
    await settle();
    assert.deepEqual(watch.written.at(-1), { type: "pong" });
    assert.equal(room.written[0].find((m) => m.thread).thread.thread, "7");

    room.send({ chat: { thread: "7", no: 1, date: 10, content: "こんにちは" } });
    await settle();
    assert.deepEqual(
      received.map((c) => c.text),
      ["こんにちは"],
    );

    watch.send({ type: "disconnect" });
    await settle();
    assert.equal(room.closed, true);
    source.close();
  });
});
