import assert from "node:assert/strict"
import test from "node:test"

import { decodeFilesDisplay, FILES_DISPLAY_DEFAULTS, FILES_DISPLAY_KEY, FILES_UI_STATE } from "./ui-state"

test("the files display settings migrate from localStorage once and decode defensively", async () => {
  const legacy = JSON.stringify({ mark: "both", limitRows: 30, showChanges: "yes" })
  const entries = await FILES_UI_STATE.legacy!.read((k) => (k === "vtl.v3.files.display" ? legacy : null))
  assert.deepEqual(entries, { [FILES_DISPLAY_KEY]: { ...FILES_DISPLAY_DEFAULTS, mark: "both", limitRows: 30 } })
  assert.deepEqual(await FILES_UI_STATE.legacy!.read(() => null), {})
  assert.equal(decodeFilesDisplay(undefined), FILES_DISPLAY_DEFAULTS)
  assert.equal(decodeFilesDisplay({ mark: "nope" }).mark, "lines")
})
