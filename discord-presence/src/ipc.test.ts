import assert from "node:assert/strict";
import { test } from "node:test";
import { Decoder, encode, Op } from "./ipc.ts";

test("a frame read back whole gives the opcode and the JSON sent", () => {
  const frame = encode(Op.Handshake, { v: 1, client_id: "123" });
  assert.deepEqual(new Decoder().push(frame), [{ op: Op.Handshake, data: { v: 1, client_id: "123" } }]);
});

test("frames split across reads and joined in one read are all reassembled", () => {
  const a = encode(Op.Frame, { evt: "READY", data: { user: { username: "ゆーざー" } } });
  const b = encode(Op.Frame, { cmd: "SET_ACTIVITY", nonce: "1" });
  const joined = new Uint8Array(a.length + b.length);
  joined.set(a);
  joined.set(b, a.length);
  const decoder = new Decoder();
  assert.deepEqual(decoder.push(joined.subarray(0, 5)), []);
  assert.deepEqual(decoder.push(joined.subarray(5, a.length + 3)), [
    { op: Op.Frame, data: { evt: "READY", data: { user: { username: "ゆーざー" } } } },
  ]);
  assert.deepEqual(decoder.push(joined.subarray(a.length + 3)), [
    { op: Op.Frame, data: { cmd: "SET_ACTIVITY", nonce: "1" } },
  ]);
});
