import assert from "node:assert/strict";
import { test } from "node:test";
import { BroadcastClock, Timeline } from "./timeline.ts";

test("Timeline hands out consecutive stretches as playback moves on", () => {
  const timeline = new Timeline();
  assert.equal(timeline.advance(10_000), "reset");
  assert.deepEqual(timeline.advance(10_100), { from: 10_000, to: 10_100 });
  assert.deepEqual(timeline.advance(10_250), { from: 10_100, to: 10_250 });
  assert.equal(timeline.advance(10_250), null);
});

test("Timeline treats a jump forward or back as a seek", () => {
  const timeline = new Timeline();
  timeline.advance(10_000);
  assert.equal(timeline.advance(60_000), "reset");
  assert.equal(timeline.advance(30_000), "reset");
  assert.deepEqual(timeline.advance(30_100), { from: 30_000, to: 30_100 });
});

test("BroadcastClock runs on between reports and stands still while paused", () => {
  const clock = new BroadcastClock();
  assert.equal(clock.now(0), null);
  clock.update(1_000_000, false, 500);
  assert.equal(clock.now(800), 1_000_300);
  clock.update(1_000_300, true, 800);
  assert.equal(clock.now(5_000), 1_000_300);
});
