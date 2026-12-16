import assert from "node:assert/strict";
import { test } from "node:test";
import { CommentStore, parseChat } from "./comments.ts";

test("parseChat reads the time, text and commands of a kakolog chat", () => {
  const comment = parseChat({
    thread: "lv1",
    no: "4672",
    date: "1797261234",
    date_usec: "333749",
    mail: "184 shita red big",
    content: "語るおじさん",
  });
  assert.deepEqual(comment, {
    key: "lv1:4672",
    atMs: 1797261234333,
    text: "語るおじさん",
    color: "#FF0000",
    position: "shita",
    size: "big",
  });
});

test("parseChat defaults to a white, medium, flowing comment and takes #rrggbb colors", () => {
  const plain = parseChat({ thread: 1, no: 2, date: 10, content: "www" });
  assert.equal(plain?.color, "#FFFFFF");
  assert.equal(plain?.position, "naka");
  assert.equal(plain?.size, "medium");
  assert.equal(parseChat({ date: 10, mail: "#00ff88", content: "a" })?.color, "#00FF88");
});

test("parseChat drops operator commands, deleted and empty comments", () => {
  assert.equal(parseChat({ date: 1, content: "/disconnect" }), null);
  assert.equal(parseChat({ date: 1, content: "x", deleted: 1 }), null);
  assert.equal(parseChat({ date: 1, content: "  " }), null);
  assert.equal(parseChat({ content: "no date" }), null);
});

const at = (key: string, atMs: number) =>
  parseChat({ thread: "t", no: key, date: atMs / 1000, content: key });

test("CommentStore returns the comments of (from, to] in time order without duplicates", () => {
  const store = new CommentStore();
  store.add([at("c", 3000), at("a", 1000)].filter((c) => c !== null));
  store.add([at("b", 2000), at("a", 1000)].filter((c) => c !== null));
  assert.equal(store.size, 3);
  assert.deepEqual(
    store.between(1000, 3000).map((c) => c.text),
    ["b", "c"],
  );
  assert.deepEqual(
    store.between(0, 1000).map((c) => c.text),
    ["a"],
  );
});

test("CommentStore forgets old comments and accepts them again", () => {
  const store = new CommentStore();
  store.add([at("a", 1000), at("b", 2000)].filter((c) => c !== null));
  store.dropBefore(2000);
  assert.deepEqual(
    store.between(0, 5000).map((c) => c.text),
    ["b"],
  );
  store.add([at("a", 1000)].filter((c) => c !== null));
  assert.equal(store.size, 2);
});
