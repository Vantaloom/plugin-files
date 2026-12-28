import assert from "node:assert/strict"
import test from "node:test"

import { type MenuContext, menuGroups } from "./menu-items"

const context: MenuContext = { local: true, favorite: () => "add", canCreate: true, atVirtualRoot: false }
const items = (...args: Parameters<typeof menuGroups>) => menuGroups(...args).flat()

test("a folder, a file and a drive get what fits them", () => {
  const one = (kind: "folder" | "file" | "drive", ctx = context) =>
    items({ type: "entries", entries: [{ path: "p", kind }] }, ctx)
  assert.deepEqual(one("folder"), ["open", "openInManager", "addFavorite", "rename", "copyName", "copyPath"])
  assert.deepEqual(one("file"), ["choose", "openWithSystem", "rename", "copyName", "copyPath"])
  assert.deepEqual(one("drive", { ...context, favorite: () => null }), ["open", "openInManager", "copyName", "copyPath"])
  assert.deepEqual(one("file", { ...context, local: false }), ["choose", "rename", "copyName", "copyPath"])
})

test("several items can only be copied", () => {
  const entries = [{ path: "a", kind: "file" as const }, { path: "b", kind: "folder" as const }]
  assert.deepEqual(items({ type: "entries", entries }, context), ["copyName", "copyPath"])
})

test("blank space and places", () => {
  assert.deepEqual(items({ type: "blank", path: "p" }, context), ["newFolder", "addFavorite", "refresh", "copyPath"])
  assert.deepEqual(
    items({ type: "blank", path: "" }, { ...context, canCreate: false, atVirtualRoot: true, favorite: () => null }),
    ["refresh"]
  )
  assert.deepEqual(items({ type: "place", path: "p", favorite: true }, context), ["open", "removeFavorite", "copyName", "copyPath"])
  assert.deepEqual(items({ type: "place", path: "p", favorite: false }, context), ["open", "copyPath"])
})
