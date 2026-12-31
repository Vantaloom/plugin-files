import assert from "node:assert/strict"
import test from "node:test"
import { create } from "@bufbuild/protobuf"
import {
  ListWorkspaceDirectoryResponseSchema,
  ListWorkspaceGitChangesResponseSchema,
  ReadWorkspaceFileResponseSchema,
  SearchWorkspacePathsResponseSchema,
  SyncWorkspaceRootsResponseSchema,
  WatchWorkspaceResponseSchema,
  WorkspaceChangeStatus,
  WorkspaceContentKind,
  WorkspaceEntryKind,
  WorkspaceEntrySchema,
  WorkspaceFileChangeSchema,
  WorkspaceRootItemSchema,
  WriteWorkspaceFileResponseSchema,
} from "@vantaloom/contracts"

import {
  qualifyFrontendRootId,
  splitQualifiedRootId,
  WORKING_VERSION,
  type WorkspaceRpcClient,
} from "./file-read-cache"
import { WorkspaceFilesCore } from "./workspace-files-core"

const LOCAL_CANONICAL = "node-112233445566"
const SHARED_SERVER_ROOT_ID = "ws-app-12345678"

function normalizeNodeId(raw?: string): string {
  const clean = raw?.trim() || "local"
  if (clean === "local" || clean === LOCAL_CANONICAL) return "local"
  return clean
}

test("qualifyFrontendRootId & splitQualifiedRootId: preserves local IDs and qualifies remote IDs", () => {
  assert.equal(qualifyFrontendRootId("local", SHARED_SERVER_ROOT_ID), SHARED_SERVER_ROOT_ID)
  const remoteId = qualifyFrontendRootId("node-b", SHARED_SERVER_ROOT_ID)
  assert.equal(remoteId, `node-b:${SHARED_SERVER_ROOT_ID}`)
  assert.equal(remoteId.includes("::"), false, "must not collide with companion-files '::' tree separator")
  assert.deepEqual(splitQualifiedRootId(SHARED_SERVER_ROOT_ID), { serverRootId: SHARED_SERVER_ROOT_ID })
  assert.deepEqual(splitQualifiedRootId(remoteId), {
    nodeId: "node-b",
    serverRootId: SHARED_SERVER_ROOT_ID,
  })
})

test("没有工作文件夹时也按会话传入的宿主同步并订阅草稿区", async () => {
  const calls: Array<[string | undefined, string | undefined, string[]]> = []
  const subscriptions: string[] = []
  const rpc = {
    async syncWorkspaceRoots(
      req: { meta?: { targetNodeId?: string }; paths: string[] },
      opts?: { headers?: Record<string, string> }
    ) {
      calls.push([req.meta?.targetNodeId, opts?.headers?.["X-Vantaloom-Node-Id"], req.paths])
      return create(SyncWorkspaceRootsResponseSchema, {
        roots: [{ id: "scratch", scratchpad: true }],
      })
    },
    async listWorkspaceDirectory() {
      return create(ListWorkspaceDirectoryResponseSchema, { exists: true })
    },
    async *watchWorkspace(_: unknown, opts: { signal: AbortSignal }) {
      await new Promise<void>((resolve) => opts.signal.addEventListener("abort", () => resolve(), { once: true }))
    },
  } as unknown as WorkspaceRpcClient
  const core = new WorkspaceFilesCore({
    isLiveV3: () => true,
    rpc: () => rpc,
    normalizeNodeId,
    conversationNodeId: () => "local",
    subscribeRootsTopic: (node) => {
      subscriptions.push(node)
      return () => {}
    },
    recordAudit: () => {},
    toastError: (msg) => assert.fail(msg),
  })
  try {
    await core.syncConversationRootsAsync("conv-remote", [], "node-b")
    assert.deepEqual(calls, [["node-b", "node-b", []]])
    assert.deepEqual(subscriptions, ["node-b"])
    assert.equal(core.roots("conv-remote")[0]?.id, "node-b:scratch")
    await core.syncConversationRootsAsync("conv-local", [], LOCAL_CANONICAL)
    assert.equal(core.roots("conv-local")[0]?.id, "scratch")
  } finally {
    core.dispose()
  }
})

test("WorkspaceFilesCore [MEDIUM-1]: mounts /srv/app with identical serverRootId on local and node-b without collision", async () => {
  const dirCalls: Array<{ nodeId: string; rootId: string; header?: string }> = []
  const readCalls: Array<{ nodeId: string; rootId: string; path: string; header?: string }> = []
  const writeCalls: Array<{ nodeId: string; rootId: string; path: string; text: string; header?: string }> = []
  const searchCalls: Array<{ nodeId: string; rootId: string; header?: string }> = []
  const watchCalls: Array<{ nodeId: string; rootId: string; header?: string }> = []

  let remoteVersionCount = 1
  const remoteWatchGate: { trigger: (() => void) | null } = { trigger: null }

  const rpc = {
    async syncWorkspaceRoots(
      req: { meta?: { targetNodeId?: string }; paths: string[] },
      opts?: { headers?: Record<string, string> }
    ) {
      const targetNode = opts?.headers?.["X-Vantaloom-Node-Id"] ?? req.meta?.targetNodeId ?? "local"
      if (req.paths.length === 0) {
        return create(SyncWorkspaceRootsResponseSchema, { roots: [] })
      }
      const isRemote = targetNode === "node-b"
      return create(SyncWorkspaceRootsResponseSchema, {
        roots: [
          create(WorkspaceRootItemSchema, {
            id: SHARED_SERVER_ROOT_ID,
            name: "app",
            displayPath: "/srv/app",
            nodeId: isRemote ? "node-b" : LOCAL_CANONICAL,
            treeRevision: isRemote ? 10n : 1n,
          }),
        ],
      })
    },

    async listWorkspaceDirectory(
      req: { target?: { nodeId?: string }; rootId: string; dir: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = req.target?.nodeId ?? "local"
      dirCalls.push({ nodeId, rootId: req.rootId, header: opts?.headers?.["X-Vantaloom-Node-Id"] })
      const fileName = nodeId === "node-b" ? `remote-v${remoteVersionCount}.ts` : "local-main.ts"
      return create(ListWorkspaceDirectoryResponseSchema, {
        exists: true,
        treeRevision: nodeId === "node-b" ? BigInt(10 + remoteVersionCount) : 2n,
        entries: [
          create(WorkspaceEntrySchema, {
            name: fileName,
            path: fileName,
            kind: WorkspaceEntryKind.FILE,
          }),
        ],
      })
    },

    async listWorkspaceGitChanges(
      req: { target?: { nodeId?: string }; rootId: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = opts?.headers?.["X-Vantaloom-Node-Id"] ?? req.target?.nodeId ?? "local"
      assert.equal(req.rootId, SHARED_SERVER_ROOT_ID)
      return create(ListWorkspaceGitChangesResponseSchema, {
        changes: [
          create(WorkspaceFileChangeSchema, {
            path: nodeId === "node-b" ? "remote.ts" : "local.ts",
            status: WorkspaceChangeStatus.MODIFIED,
            additions: nodeId === "node-b" ? 7 : 2,
            deletions: 0,
          }),
        ],
      })
    },

    async readWorkspaceFile(
      req: { target?: { nodeId?: string }; rootId: string; path: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = req.target?.nodeId ?? "local"
      readCalls.push({
        nodeId,
        rootId: req.rootId,
        path: req.path,
        header: opts?.headers?.["X-Vantaloom-Node-Id"],
      })
      const body = nodeId === "node-b" ? "// from node-b\n" : "// from local\n"
      return create(ReadWorkspaceFileResponseSchema, {
        exists: true,
        path: req.path,
        versionId: WORKING_VERSION,
        kind: WorkspaceContentKind.TEXT,
        text: body,
        byteSize: BigInt(body.length),
      })
    },

    async writeWorkspaceFile(
      req: { meta?: { targetNodeId?: string }; rootId: string; path: string; text: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = req.meta?.targetNodeId ?? "local"
      writeCalls.push({
        nodeId,
        rootId: req.rootId,
        path: req.path,
        text: req.text,
        header: opts?.headers?.["X-Vantaloom-Node-Id"],
      })
      return create(WriteWorkspaceFileResponseSchema, {})
    },

    async searchWorkspacePaths(
      req: { target?: { nodeId?: string }; rootId: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = req.target?.nodeId ?? "local"
      searchCalls.push({ nodeId, rootId: req.rootId, header: opts?.headers?.["X-Vantaloom-Node-Id"] })
      return create(SearchWorkspacePathsResponseSchema, {
        entries: [
          create(WorkspaceEntrySchema, {
            name: nodeId === "node-b" ? "remote-hit.ts" : "local-hit.ts",
            path: nodeId === "node-b" ? "remote-hit.ts" : "local-hit.ts",
            kind: WorkspaceEntryKind.FILE,
          }),
        ],
      })
    },

    watchWorkspace(
      req: { target?: { nodeId?: string }; rootId: string },
      opts?: { signal?: AbortSignal; headers?: Record<string, string> }
    ) {
      const nodeId = req.target?.nodeId ?? "local"
      watchCalls.push({ nodeId, rootId: req.rootId, header: opts?.headers?.["X-Vantaloom-Node-Id"] })
      return (async function* () {
        if (nodeId === "node-b") {
          await new Promise<void>((resolve) => {
            remoteWatchGate.trigger = resolve
            opts?.signal?.addEventListener("abort", () => resolve(), { once: true })
          })
          if (!opts?.signal?.aborted) {
            // Backend echoes raw bare serverRootId on the wire
            yield create(WatchWorkspaceResponseSchema, {
              rootId: SHARED_SERVER_ROOT_ID,
              treeRevision: 15n,
              fullRescan: false,
              changedDirs: [""],
              gitDirty: false,
            })
          }
        }
        await new Promise<void>((resolve) => {
          opts?.signal?.addEventListener("abort", () => resolve(), { once: true })
        })
      })()
    },
  } as unknown as WorkspaceRpcClient

  const core = new WorkspaceFilesCore({
    isLiveV3: () => true,
    rpc: () => rpc,
    normalizeNodeId,
    conversationNodeId: () => "local",
    subscribeRootsTopic: () => () => {},
    recordAudit: () => {},
    toastError: (msg) => {
      throw new Error(`Unexpected toastError: ${msg}`)
    },
  })

  await core.syncConversationRootsAsync("conv-1", ["/srv/app", "machine://node-b/srv/app"])
  await new Promise((r) => setTimeout(r, 20))

  const roots = core.roots("conv-1")
  assert.equal(roots.length, 2)

  const localRoot = roots.find((r) => !r.machine)
  const remoteRoot = roots.find((r) => r.machine === "node-b")
  assert.ok(localRoot, "local root must exist with undefined machine")
  assert.ok(remoteRoot, "node-b root must exist with machine='node-b'")

  // Local root ID stays 100% unchanged; remote root ID is qualified and collision-free
  assert.equal(localRoot.id, SHARED_SERVER_ROOT_ID)
  assert.notEqual(remoteRoot.id, localRoot.id)
  assert.equal(remoteRoot.id, `node-b:${SHARED_SERVER_ROOT_ID}`)

  // Both roots primed independent directory trees & git changes with raw serverRootId on the wire
  assert.deepEqual(
    core.list(localRoot.id, "")?.map((e) => e.name),
    ["local-main.ts"]
  )
  assert.deepEqual(
    core.list(remoteRoot.id, "")?.map((e) => e.name),
    ["remote-v1.ts"]
  )
  assert.deepEqual(
    core.gitChanges(localRoot.id, "uncommitted").map((c) => c.path),
    ["local.ts"]
  )
  assert.deepEqual(
    core.gitChanges(remoteRoot.id, "uncommitted").map((c) => c.path),
    ["remote.ts"]
  )

  // Both watch streams opened distinctly, each sending raw serverRootId to its own node
  assert.equal(watchCalls.length, 2)
  assert.deepEqual(
    watchCalls.find((c) => c.nodeId === "local"),
    { nodeId: "local", rootId: SHARED_SERVER_ROOT_ID, header: undefined }
  )
  assert.deepEqual(
    watchCalls.find((c) => c.nodeId === "node-b"),
    { nodeId: "node-b", rootId: SHARED_SERVER_ROOT_ID, header: "node-b" }
  )

  // Reading & writing on localRoot routes strictly to "local" (not overwritten by "node-b"!)
  assert.equal(core.read(localRoot.id, "index.ts"), undefined)
  assert.equal(core.read(remoteRoot.id, "index.ts"), undefined)
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(core.read(localRoot.id, "index.ts")?.text, "// from local\n")
  assert.equal(core.read(remoteRoot.id, "index.ts")?.text, "// from node-b\n")
  assert.deepEqual(
    readCalls.find((c) => c.nodeId === "local"),
    { nodeId: "local", rootId: SHARED_SERVER_ROOT_ID, path: "index.ts", header: undefined }
  )
  assert.deepEqual(
    readCalls.find((c) => c.nodeId === "node-b"),
    { nodeId: "node-b", rootId: SHARED_SERVER_ROOT_ID, path: "index.ts", header: "node-b" }
  )

  await core.write(localRoot.id, "index.ts", "local edit")
  await core.write(remoteRoot.id, "index.ts", "remote edit")
  assert.deepEqual(writeCalls, [
    { nodeId: "local", rootId: SHARED_SERVER_ROOT_ID, path: "index.ts", text: "local edit", header: undefined },
    { nodeId: "node-b", rootId: SHARED_SERVER_ROOT_ID, path: "index.ts", text: "remote edit", header: "node-b" },
  ])

  const localHits = await core.search(localRoot.id, "hit")
  const remoteHits = await core.search(remoteRoot.id, "hit")
  assert.equal(localHits[0]?.name, "local-hit.ts")
  assert.equal(remoteHits[0]?.name, "remote-hit.ts")
  assert.equal(searchCalls.length, 2)

  // Emit watch delta on node-b (with bare wire rootId = "ws-app-12345678"):
  // must re-qualify and refresh ONLY node-b's directory cache, leaving local untouched!
  const localDirCallsBefore = dirCalls.filter((c) => c.nodeId === "local").length
  remoteVersionCount = 2
  assert.ok(remoteWatchGate.trigger, "remote watch stream must be active")
  remoteWatchGate.trigger()
  await new Promise((r) => setTimeout(r, 25))

  assert.deepEqual(
    core.list(remoteRoot.id, "")?.map((e) => e.name),
    ["remote-v2.ts"]
  )
  assert.equal(
    dirCalls.filter((c) => c.nodeId === "local").length,
    localDirCallsBefore,
    "remote watch delta must not trigger local directory refetch"
  )

  core.dispose()
})
