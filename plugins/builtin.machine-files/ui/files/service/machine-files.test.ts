import assert from "node:assert/strict"
import test from "node:test"
import { Code, ConnectError } from "@connectrpc/connect"
import { readDirectory } from "./directory-read"

import type { FsEntry } from "../../modules/machine-files/api"
import {
  MachineFsMutations,
  type MachineFilesRpcClient,
} from "./machine-fs-mutations"

test("stale picker locations treat files like missing directories but keep real read errors", async () => {
  const file = new ConnectError("The directory name is invalid.", Code.FailedPrecondition)
  assert.equal(await readDirectory(Promise.reject(file)), undefined)
  assert.equal(await readDirectory(Promise.resolve({ exists: false })), undefined)
  const empty = { exists: true, entries: [] }
  assert.equal(await readDirectory(Promise.resolve(empty)), empty)
  for (const code of [Code.PermissionDenied, Code.DeadlineExceeded, Code.Unavailable, Code.Internal]) {
    const error = new ConnectError("The directory name is invalid.", code)
    await assert.rejects(readDirectory(Promise.reject(error)), (caught) => caught === error)
  }
})

test("MachineFsMutations: sends deduplicated folder name to remote node with X-Vantaloom-Node-Id and rolls back on failure", async () => {
  const sentRequests: Array<{ dirPath: string; name: string; headers?: Record<string, string> }> = []
  const toasted: string[] = []
  let shouldFail = false

  const rpc = {
    async createDirectory(
      req: { dirPath: string; name: string },
      opts?: { headers?: Record<string, string> }
    ) {
      sentRequests.push({ dirPath: req.dirPath, name: req.name, headers: opts?.headers })
      if (shouldFail) throw new Error("Access Denied")
      return {}
    },
    async renameEntry() {
      throw new Error("Permission Denied")
    },
  } as unknown as MachineFilesRpcClient

  const dirCache = new Map<string, readonly FsEntry[]>()
  const initialEntries: readonly FsEntry[] = [
    { name: "New folder", path: "/home/ubuntu/New folder", kind: "folder", type: "Folder" },
  ]
  dirCache.set("linux-box::/home/ubuntu", initialEntries)

  const seenCacheKeyMachines: Array<string | undefined> = []
  const mutations = new MachineFsMutations({
    isConnected: () => true,
    rpc: () => rpc,
    separator: () => "/",
    cacheKey: (nodeId, dirPath, machine) => {
      seenCacheKeyMachines.push(machine?.os)
      return `${nodeId}::${dirPath}`
    },
    dirCache,
    fetchDirectory: async () => {},
    toastError: (msg) => toasted.push(msg),
    emit: () => {},
  })

  // 1. mkdir deduplicates "New folder" -> "New folder (2)" and sends "New folder (2)" + X-Vantaloom-Node-Id
  const created = mutations.mkdir({ id: "linux-box", os: "linux/amd64" }, "/home/ubuntu", "New folder")
  assert.equal(created.name, "New folder (2)")
  assert.equal(sentRequests.length, 1)
  assert.equal(sentRequests[0]!.name, "New folder (2)")
  assert.deepEqual(sentRequests[0]!.headers, { "X-Vantaloom-Node-Id": "linux-box" })

  // 2. mkdir failure rolls back optimistic entry and surfaces toastError
  shouldFail = true
  const snapshotBeforeFail = dirCache.get("linux-box::/home/ubuntu")!
  const failedEntry = mutations.mkdir({ id: "linux-box", os: "linux/amd64" }, "/home/ubuntu", "New folder")
  assert.equal(failedEntry.name, "New folder (3)")
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(dirCache.get("linux-box::/home/ubuntu"), snapshotBeforeFail)
  assert.equal(dirCache.has(`linux-box::${failedEntry.path}`), false)
  assert.equal(toasted.length, 1)

  // 3. rename failure rolls back optimistic rename and surfaces toastError
  const renamed = mutations.rename(
    { id: "linux-box", os: "linux/amd64" },
    "/home/ubuntu/New folder",
    "RenamedFolder"
  )
  assert.equal(renamed?.name, "RenamedFolder")
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(dirCache.get("linux-box::/home/ubuntu")?.[0]?.name, "New folder")
  assert.equal(toasted.length, 2)
  assert.ok(seenCacheKeyMachines.length > 0 && seenCacheKeyMachines.every((os) => os === "linux/amd64"))
})
