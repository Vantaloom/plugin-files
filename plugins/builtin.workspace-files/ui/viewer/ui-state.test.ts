import assert from "node:assert/strict"
import test from "node:test"

import {
  CHANGES_DIFF_VIEW_KEY,
  CHANGES_IGNORE_WHITESPACE_KEY,
  CHANGES_WRAP_KEY,
  decodeDiffView,
  decodeFlag,
  DIFF_TAB_VIEW_KEY,
  DIFF_TAB_WRAP_KEY,
  TAB_CHANGES_UI_STATE,
} from "./ui-state"

test("diff / changes view prefs migrate from their old string values once", async () => {
  const stored: Record<string, string> = {
    "vtl.v3.changes.diff-view": "split",
    "vtl.v3.changes.ignore-whitespace": "1",
    "vtl.v3.changes.wrap": "0",
    "vtl.v3.diff-tab.view": "unified",
  }
  assert.deepEqual(await TAB_CHANGES_UI_STATE.legacy!.read((k) => stored[k] ?? null), {
    [CHANGES_DIFF_VIEW_KEY]: "split",
    [CHANGES_IGNORE_WHITESPACE_KEY]: true,
    [CHANGES_WRAP_KEY]: false,
    [DIFF_TAB_VIEW_KEY]: "unified",
  })
  assert.equal(TAB_CHANGES_UI_STATE.legacy!.keys.length, 5)
  assert.ok(!(DIFF_TAB_WRAP_KEY in (await TAB_CHANGES_UI_STATE.legacy!.read((k) => stored[k] ?? null))))
})

test("diff prefs decode what the backend holds", () => {
  assert.equal(decodeDiffView("split"), "split")
  assert.equal(decodeDiffView(undefined), "unified")
  assert.equal(decodeFlag(true), true)
  assert.equal(decodeFlag("1"), false)
})
