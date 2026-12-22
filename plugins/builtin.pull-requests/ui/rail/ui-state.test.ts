import assert from "node:assert/strict"
import test from "node:test"

import { REVIEW_UI_STATE, REVIEW_VIEW_KEY } from "./ui-state"

test("the review panel view migrates from localStorage once, as stored", async () => {
  const view = { sort: "number", group: "repo" }
  assert.deepEqual(await REVIEW_UI_STATE.legacy!.read((k) => (k === "vtl.v3.reviews.view" ? JSON.stringify(view) : null)), {
    [REVIEW_VIEW_KEY]: view,
  })
  assert.deepEqual(await REVIEW_UI_STATE.legacy!.read(() => null), {})
  assert.equal(REVIEW_UI_STATE.namespace, "builtin.rail-review")
})
