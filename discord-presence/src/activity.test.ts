import assert from "node:assert/strict";
import { test } from "node:test";
import { activityOf } from "./activity.ts";

const program = {
  name: "［新］彼方から　＃１０",
  service: "ＷＯＷＯＷプライム",
  startAt: "2026-12-16T00:00:00+09:00",
  durationMs: 1_800_000,
};

test("a live programme shows as watching it, with its channel and its time on air", () => {
  assert.deepEqual(
    activityOf({ mode: "live", title: program.name, service: { name: "ＷＯＷＯＷプライム" }, program }),
    {
      type: 3,
      status_display_type: 2,
      details: "[新]彼方から #10",
      state: "WOWOWプライム",
      timestamps: { start: Date.parse("2026-12-15T15:00:00Z"), end: Date.parse("2026-12-15T15:30:00Z") },
    },
  );
});

test("the enricher's work and episode win over the EPG title", () => {
  const activity = activityOf({
    mode: "live",
    title: program.name,
    program,
    enrichment: { work: "彼方から", episode: "第10話" },
  });
  assert.equal(activity?.details, "彼方から 第10話");
});

test("a title too long for Discord is cut at 128 characters", () => {
  const activity = activityOf({ mode: "live", title: "あ".repeat(200) });
  assert.equal([...(activity?.details ?? "")].length, 128);
  assert.equal(activity?.timestamps, undefined);
});

test("nothing shows unless a live service plays", () => {
  for (const mode of ["idle", "recorded", "file"])
    assert.equal(activityOf({ mode, title: program.name, program }), null);
  assert.equal(activityOf({ mode: "live", title: "" }), null);
});
