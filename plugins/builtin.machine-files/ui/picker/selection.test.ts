import assert from "node:assert/strict"
import test from "node:test"

import { resolveTypedEntry, selectedTargets, selectionAction } from "./selection"

const folder = { path: "C:\\Downloads", kind: "folder" } as const
const archive = { path: "C:\\Downloads\\Pirten 1.0.5.vtlx", kind: "file" } as const
const text = { path: 'C:\\Downloads\\a.txt', kind: "file" } as const

test("confirms selected files with their exact paths and keeps folder navigation separate", () => {
  assert.deepEqual(selectionAction(selectedTargets([archive], false), false), {
    kind: "finish", paths: [archive.path],
  })
  assert.deepEqual(selectionAction(selectedTargets([folder, archive, text], false), false), {
    kind: "finish", paths: [archive.path, text.path],
  })
  assert.deepEqual(selectionAction(selectedTargets([folder], false), false), { kind: "navigate", path: folder.path })
  assert.deepEqual(selectionAction(selectedTargets([folder], true), true), { kind: "finish", paths: [folder.path] })
})

test("a typed VTLX waits for the parent listing and never lists the file as a directory", async () => {
  const requested: string[] = []
  let resolveParent!: (entries: readonly [typeof archive]) => void
  const listing = new Promise<readonly [typeof archive]>((resolve) => { resolveParent = resolve })
  const target = resolveTypedEntry(archive.path.toLowerCase(), folder.path, true, (path) => {
    requested.push(path)
    return listing
  })
  let settled = false
  void target.then(() => { settled = true })
  await Promise.resolve()
  assert.equal(settled, false)
  resolveParent([archive])
  assert.deepEqual(await target, archive)
  assert.deepEqual(requested, [folder.path])
})

test("distinguishes a confirmed empty directory, a missing path, and a failed read", async () => {
  const empty = "/tmp/empty"
  const load = async (path: string) => path === empty ? [] : undefined
  assert.deepEqual(await resolveTypedEntry(empty, "/tmp", false, load), { path: empty, kind: "folder" })
  assert.equal(await resolveTypedEntry("/tmp/missing", "/tmp", false, load), undefined)
  await assert.rejects(resolveTypedEntry("/tmp/no-access", "/tmp", false, async () => {
    throw new Error("Permission denied")
  }), /Permission denied/)
  assert.deepEqual(selectionAction([folder, archive], false), { kind: "need-file" })
  assert.deepEqual(selectionAction([archive], true), { kind: "need-folder" })
})
