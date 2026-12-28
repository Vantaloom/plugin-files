import assert from "node:assert/strict"
import test from "node:test"

import { findPlace, isFavoritePlace } from "./favorite-places"

test("only the user's own quick places are favorites", () => {
  assert.equal(isFavoritePlace({ id: "fav-abc", section: "quick" }), true)
  assert.equal(isFavoritePlace({ id: "desktop", section: "quick" }), false)
  assert.equal(isFavoritePlace({ id: "home", section: "top" }), false)
  assert.equal(isFavoritePlace({ id: "drive-c", section: "drives" }), false)
})

test("findPlace ignores case and trailing separators", () => {
  const places = [{ path: "D:\\Work\\App" }, { path: "C:\\" }, { path: "/" }]
  assert.equal(findPlace(places, "d:\\work\\app\\"), places[0])
  assert.equal(findPlace(places, "C:"), places[1])
  assert.equal(findPlace(places, "/"), places[2])
  assert.equal(findPlace(places, "D:\\Work"), undefined)
})
