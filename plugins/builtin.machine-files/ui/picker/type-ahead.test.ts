import assert from "node:assert/strict"
import test from "node:test"

import { typeAhead, typeAheadIndex } from "./type-ahead"

const names = ["apps", "Scripts", "server", "src", "测试"]

test("repeating a key walks through the items that start with it and wraps", () => {
  assert.equal(typeAheadIndex(names, -1, "s"), 1)
  assert.equal(typeAheadIndex(names, 1, "ss"), 2)
  assert.equal(typeAheadIndex(names, 3, "sss"), 1)
})

test("different keys narrow by prefix and keep a matching item", () => {
  assert.equal(typeAheadIndex(names, 1, "sr"), 3)
  assert.equal(typeAheadIndex(names, 2, "se"), 2)
  assert.equal(typeAheadIndex(names, 0, "x"), -1)
  assert.equal(typeAheadIndex(names, -1, "测"), 4)
  assert.equal(typeAheadIndex([], -1, "a"), -1)
})

test("a pause starts over", () => {
  const first = typeAhead({ text: "", at: 0 }, "S", 5000)
  assert.equal(typeAhead(first, "r", 5500).text, "sr")
  assert.equal(typeAhead(first, "r", 7000).text, "r")
})
