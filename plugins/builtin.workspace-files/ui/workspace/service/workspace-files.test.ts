import assert from "node:assert/strict"
import test from "node:test"
import { create } from "@bufbuild/protobuf"
import {
  ReadWorkspaceFileResponseSchema,
  WorkspaceContentKind,
} from "@vantaloom/contracts"

import { WorkspaceFileMutations } from "./file-mutations"
import {
  nodeHeaders,
  parseFolderUri,
  WORKING_VERSION,
  WorkspaceFileReadCache,
  type WorkspaceRpcClient,
} from "./file-read-cache"
import { WorkspaceWatcherManager } from "./workspace-watcher"

test("parseFolderUri & nodeHeaders: supports local and remote machine://<nodeId>/... URIs", () => {
  assert.deepEqual(parseFolderUri("D:\\Projects\\app"), { nodeId: "local", path: "D:\\Projects\\app" })
  assert.deepEqual(parseFolderUri("machine://local/D:/Projects/app"), { nodeId: "local", path: "D:/Projects/app" })
  assert.deepEqual(parseFolderUri("machine://gpu-box//home/ubuntu/repo"), {
    nodeId: "gpu-box",
    path: "/home/ubuntu/repo",
  })
  assert.deepEqual(parseFolderUri("machine://dev-mac/Users/alice/work"), {
    nodeId: "dev-mac",
    path: "/Users/alice/work",
  })
  assert.equal(nodeHeaders("local"), undefined)
  assert.deepEqual(nodeHeaders("gpu-box"), { "X-Vantaloom-Node-Id": "gpu-box" })
})

test("WorkspaceFileReadCache: returns 'error' on disconnect or RPC failure without poisoning cache", async () => {
  let connected = false
  let shouldFail = true
  const seenHeaders: Array<Record<string, string> | undefined> = []

  const rpc = {
    async readWorkspaceFile(_req: unknown, opts?: { headers?: Record<string, string> }) {
      seenHeaders.push(opts?.headers)
      if (shouldFail) throw new Error("RPC unavailable")
      return create(ReadWorkspaceFileResponseSchema, {
        exists: true,
        path: "src/index.ts",
        versionId: WORKING_VERSION,
        kind: WorkspaceContentKind.TEXT,
        text: "export const ok = 1\n",
        byteSize: 20n,
      })
    },
  } as unknown as WorkspaceRpcClient

  const cache = new WorkspaceFileReadCache({
    isConnected: () => connected,
    rpc: () => rpc,
    nodeForRoot: () => "remote-1",
    emit: () => {},
  })

  // Disconnected -> "error", never "missing"
  assert.equal(cache.contentStatus("r1", "src/index.ts"), "error")
  assert.equal(cache.diffStatus("r1", "src/index.ts", "uncommitted"), "error")
  assert.equal(cache.versionsStatus("r1", "src/index.ts"), "error")

  // Connected but RPC fails -> "error", not poisoned as undefined ("missing")
  connected = true
  assert.equal(cache.contentStatus("r1", "src/index.ts"), "loading")
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(cache.contentStatus("r1", "src/index.ts"), "error")
  assert.equal(cache.contentCache.has("r1::working::src/index.ts"), false)
  assert.deepEqual(seenHeaders[0], { "X-Vantaloom-Node-Id": "remote-1" })

  // Recovery after transient error cleared
  shouldFail = false
  cache.contentErrors.clear()
  await cache.fetchContent("r1", "src/index.ts", WORKING_VERSION, true)
  assert.equal(cache.contentStatus("r1", "src/index.ts"), "ready")
  assert.equal(cache.read("r1", "src/index.ts")?.text, "export const ok = 1\n")
})

test("重连后旧连接的迟到正文不能填入新缓存", async () => {
  const rpc = {
    async readWorkspaceFile() {
      return create(ReadWorkspaceFileResponseSchema, { exists: true, kind: WorkspaceContentKind.TEXT, text: "old" })
    },
  } as unknown as WorkspaceRpcClient
  const cache = new WorkspaceFileReadCache({
    isConnected: () => true,
    rpc: () => rpc,
    nodeForRoot: () => "peer",
    emit: () => {},
  })
  const previous = cache.fetchContent("r1", "page.html", WORKING_VERSION)
  cache.reset()
  await previous
  assert.equal(cache.contentCache.size, 0)
  assert.equal(cache.contentErrors.size, 0)
})

test("远端目录变化只后台核对受影响的工作版本，连续通知、删除和重建不丢失", async () => {
  let text = "old"
  let reads = 0
  const rpc = {
    async readWorkspaceFile() {
      reads++
      return create(ReadWorkspaceFileResponseSchema, { exists: !!text, kind: WorkspaceContentKind.TEXT, text })
    },
    async listWorkspaceDirectory() {
      return { exists: true, entries: [] }
    },
  } as unknown as WorkspaceRpcClient
  const cache = new WorkspaceFileReadCache({
    isConnected: () => true,
    rpc: () => rpc,
    nodeForRoot: () => "peer",
    emit: () => {},
  })
  const root = "peer::workspace"
  const path = "docs/sub/page.html"
  const read = () => cache.read(root, path)
  const settle = () => Promise.all(cache.inflightContents.values())
  await cache.fetchContent(root, path, WORKING_VERSION)
  const original = read()
  cache.handleDeltaEvent(root, false, ["docs-old"], true)
  cache.handleDeltaEvent(root, false, [], true)
  assert.equal(read(), original)
  assert.equal(reads, 1)
  cache.handleDeltaEvent(root, false, ["docs/sub"], true)
  assert.equal(read(), original)
  await settle()
  assert.equal(read(), original)
  assert.equal(reads, 2)
  cache.handleDeltaEvent(root, true, [], true)
  assert.equal(read(), original)
  text = "changed"
  cache.handleDeltaEvent(root, false, ["docs"], false)
  assert.equal(read(), original)
  await settle()
  read()
  await settle()
  assert.equal(read()?.text, "changed")
  assert.equal(reads, 4)
  for (text of ["", "back"]) {
    cache.handleDeltaEvent(root, true, [], true)
    read()
    await settle()
    assert.equal(read()?.text, text || undefined)
  }
})

test("WorkspaceFileMutations: rolls back contentCache on write failure, refreshes parentRel(p) on remove/move failure, and toasts errors", async () => {
  const toasted: string[] = []
  const refreshedDirs: string[] = []

  const rpc = {
    async writeWorkspaceFile() {
      throw new Error("disk full")
    },
    async removeWorkspaceEntries() {
      throw new Error("permission denied")
    },
    async moveWorkspaceEntries() {
      throw new Error("cross-device error")
    },
  } as unknown as WorkspaceRpcClient

  const cache = new WorkspaceFileReadCache({
    isConnected: () => true,
    rpc: () => rpc,
    nodeForRoot: () => "local",
    emit: () => {},
  })
  cache.fetchDir = async (_rootId: string, dir: string) => {
    refreshedDirs.push(dir)
  }

  const prevContent = {
    path: "pkg/a.ts",
    versionId: WORKING_VERSION,
    kind: "text" as const,
    text: "original",
    size: 8,
  }
  cache.contentCache.set("r1::working::pkg/a.ts", prevContent)
  cache.dirCache.set("r1::src/sub", [{ name: "file.ts", path: "src/sub/file.ts", kind: "file" }])

  const mutations = new WorkspaceFileMutations({
    isConnected: () => true,
    rpc: () => rpc,
    cache,
    nodeForRoot: () => "local",
    recordAudit: () => {},
    toastError: (msg) => toasted.push(msg),
    emit: () => {},
  })

  await assert.rejects(() => mutations.write("r1", "pkg/a.ts", "mutated"), /disk full/)
  assert.equal(cache.contentCache.get("r1::working::pkg/a.ts")?.text, "original")
  assert.equal(toasted.length, 1)

  mutations.remove("r1", ["src/sub/file.ts"])
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(cache.dirCache.get("r1::src/sub")?.length, 1)
  assert.ok(refreshedDirs.includes("src/sub"))
  assert.equal(toasted.length, 2)

  refreshedDirs.length = 0
  mutations.move("r1", ["deep/nested/item.ts"], "dest/folder")
  await new Promise((r) => setTimeout(r, 10))
  assert.ok(refreshedDirs.includes("deep/nested"))
  assert.ok(refreshedDirs.includes("dest/folder"))
  assert.equal(toasted.length, 3)
})

test("WorkspaceWatcherManager: schedules exponential-backoff reconnect on stream drop and cleans up timers", async () => {
  const scheduled: Array<{ id: number; fn: () => void; ms: number }> = []
  const cleared: number[] = []
  let nextTimerId = 1
  let streamCalls = 0

  const rpc = {
    watchWorkspace(_req: unknown, _opts?: { signal?: AbortSignal }) {
      streamCalls += 1
      return (async function* () {
        if (false) yield undefined as never
        throw new Error("stream dropped")
      })()
    },
  } as unknown as WorkspaceRpcClient

  const watcher = new WorkspaceWatcherManager({
    isConnected: () => true,
    rpc: () => rpc,
    nodeForRoot: () => "remote-node",
    onDelta: () => {},
    setTimeoutFn: (fn, ms) => {
      const id = nextTimerId++
      scheduled.push({ id, fn, ms })
      return id as unknown as ReturnType<typeof setTimeout>
    },
    clearTimeoutFn: (id) => {
      cleared.push(id as unknown as number)
    },
  })

  watcher.ensureWatch("root-1", 5n)
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(streamCalls, 1)
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0]!.ms, 500)

  // Trigger 1st reconnect -> fails again -> backoff doubles to 1000ms
  scheduled[0]!.fn()
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(streamCalls, 2)
  assert.equal(scheduled.length, 2)
  assert.equal(scheduled[1]!.ms, 1000)

  // stopAll clears active pending reconnect timer
  watcher.stopAll()
  assert.ok(cleared.includes(scheduled[1]!.id))
  assert.equal(watcher.activeWatchCount, 0)
})

test("视频数据地址能通过文件缓存，普通二进制和超限视频不生成播放地址", async () => {
  const rpc = {
    async readWorkspaceFile({ path }: { path: string }) {
      const video = path.endsWith(".mp4")
      return create(ReadWorkspaceFileResponseSchema, {
        exists: true, path, kind: WorkspaceContentKind.BINARY,
        mime: video ? "video/mp4" : "",
        dataUrl: path === "large.mp4" ? "" : video ? "data:video/mp4;base64,AAEC" : "data:application/octet-stream;base64,AAEC",
      })
    },
  } as unknown as WorkspaceRpcClient
  const cache = new WorkspaceFileReadCache({
    isConnected: () => true,
    rpc: () => rpc,
    nodeForRoot: () => "peer",
    emit: () => {},
  })
  for (const path of ["clip.mp4", "large.mp4", "other.bin"]) {
    await cache.fetchContent("r1", path, WORKING_VERSION)
    const file = cache.read("r1", path)
    assert.equal(file?.kind, "binary")
    assert.equal(file?.url, path === "clip.mp4" ? "data:video/mp4;base64,AAEC" : undefined)
  }
})

test("WorkspaceFileReadCache: transient errors self-heal after retry cooldown TTL or clearErrors(rootId)", async () => {
  let fakeNow = 1_000
  let shouldFail = true

  const rpc = {
    async readWorkspaceFile() {
      if (shouldFail) throw new Error("transient glitch")
      return create(ReadWorkspaceFileResponseSchema, {
        exists: true,
        path: "README.md",
        versionId: WORKING_VERSION,
        kind: WorkspaceContentKind.TEXT,
        text: "# Recovered\n",
        byteSize: 12n,
      })
    },
  } as unknown as WorkspaceRpcClient

  const cache = new WorkspaceFileReadCache({
    isConnected: () => true,
    rpc: () => rpc,
    nodeForRoot: () => "local",
    emit: () => {},
    errorRetryTtlMs: 3_000,
    now: () => fakeNow,
  })

  assert.equal(cache.contentStatus("r1", "README.md"), "loading")
  await new Promise((r) => setTimeout(r, 10))
  // During 3s cooldown, returns "error" without spamming retries
  fakeNow = 2_500
  assert.equal(cache.contentStatus("r1", "README.md"), "error")

  // Once 3s cooldown expires, next query automatically retries and self-heals!
  shouldFail = false
  fakeNow = 4_100
  assert.equal(cache.contentStatus("r1", "README.md"), "loading")
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(cache.contentStatus("r1", "README.md"), "ready")
  assert.equal(cache.read("r1", "README.md")?.text, "# Recovered\n")
})
