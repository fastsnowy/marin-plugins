import assert from "node:assert/strict";
import { test } from "node:test";
import { Lanes } from "./lanes.ts";

test("comments posted together go on different lines", () => {
  const lanes = new Lanes(3, 1000, 5000);
  assert.deepEqual(
    [0, 1, 2].map(() => lanes.place("naka", 200, 0)),
    [0, 1, 2],
  );
});

test("a line is reused once the last comment on it is clear", () => {
  const lanes = new Lanes(2, 1000, 5000);
  lanes.place("naka", 200, 0);
  lanes.place("naka", 200, 0);
  assert.equal(lanes.place("naka", 200, 2000), 0);
});

test("a long comment does not follow a short one it would catch up with", () => {
  const lanes = new Lanes(2, 1000, 5000);
  lanes.place("naka", 100, 0);
  // At 1000 ms the short comment is well in, but a 1000-wide one moves twice as fast and would reach it.
  assert.equal(lanes.place("naka", 1000, 1000), 1);
});

test("fixed comments stack from the top (ue) and the bottom (shita)", () => {
  const lanes = new Lanes(4, 1000, 3000);
  assert.equal(lanes.place("ue", 100, 0), 0);
  assert.equal(lanes.place("ue", 100, 0), 1);
  assert.equal(lanes.place("shita", 100, 0), 3);
  assert.equal(lanes.place("ue", 100, 3000), 0);
});
