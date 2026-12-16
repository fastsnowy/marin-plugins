import assert from "node:assert/strict";
import { test } from "node:test";
import { jikkyoId } from "./channels.ts";

test("terrestrial stations map by their full-width names, whatever the region's service id", () => {
  const cases: [string, string][] = [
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
  ];
  for (const [name, id] of cases)
    assert.equal(jikkyoId({ name, serviceId: 1024, channelType: "GR" }), id, name);
});

test("BS and CS channels map by service id, sub-channels to their main one", () => {
  assert.equal(jikkyoId({ name: "ＢＳ１１イレブン", serviceId: 211, channelType: "BS" }), "jk211");
  assert.equal(jikkyoId({ name: "ＢＳ朝日２", serviceId: 152, channelType: "BS" }), "jk151");
  assert.equal(jikkyoId({ name: "ＡＴ－Ｘ", serviceId: 333, channelType: "CS" }), "jk333");
});

test("channels without a jikkyo give null", () => {
  assert.equal(jikkyoId({ name: "Ｊ：ＣＯＭテレビ", serviceId: 23656, channelType: "GR" }), null);
  assert.equal(jikkyoId({ name: "グリーンチャンネル", serviceId: 234, channelType: "BS" }), null);
  assert.equal(jikkyoId({}), null);
});
