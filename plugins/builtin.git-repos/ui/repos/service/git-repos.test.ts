import assert from "node:assert/strict"
import test from "node:test"
import { create } from "@bufbuild/protobuf"
import { Code, ConnectError } from "@connectrpc/connect"
import {
  GetGitCommitDiffResponseSchema,
  GetGitStatusResponseSchema,
  GetGitWorkingDiffResponseSchema,
  GitBranchItemSchema,
  GitCommitItemSchema,
  GitRepoItemSchema,
  GitScanState,
  ListGitBranchesResponseSchema,
  ListGitCommitsResponseSchema,
  PageMetaSchema,
  ScanGitReposResponseSchema,
} from "@vantaloom/contracts"

import { registerMessages, setLocale } from "@vantaloom/plugin-sdk/shared/i18n"

import { GIT_OPERATION_LABEL, GIT_STATUS_LETTER } from "../labels"
import { MESSAGES, NS } from "../i18n"
import { GitCommitLogStreamer } from "./commit-log-streamer"
import { GitReposCore } from "./git-repos-core"
import {
  type GitReposRpcClient,
  mapStatus,
  nodeHeaders,
  qualifyFrontendRepoId,
  splitQualifiedRepoId,
} from "./proto-mappers"
import { GitRepoQueryCache } from "./repo-query-cache"
import { computeWorkspaceGitSignature, scanConversationGitNodes } from "./workspace-git-scanner"

test("GIT_STATUS_LETTER, GIT_OPERATION_LABEL & mapStatus: dynamic locale resolution and zero fake 'main' defaultBranch", () => {
  const unreg = registerMessages(NS, MESSAGES)
  try {
    setLocale("zh")
    assert.equal(GIT_STATUS_LETTER.added.label, MESSAGES.zh["status.added"])
    assert.equal(GIT_OPERATION_LABEL["cherry-pick"], MESSAGES.zh["op.cherryPick"])

    setLocale("en")
    assert.equal(GIT_STATUS_LETTER.added.label, MESSAGES.en["status.added"])
    assert.equal(GIT_OPERATION_LABEL["cherry-pick"], MESSAGES.en["op.cherryPick"])
  } finally {
    setLocale("zh")
    unreg()
  }

  const mapped = mapStatus(
    create(GetGitStatusResponseSchema, {
      exists: true,
      head: "abc1234",
      defaultBranch: "",
    })
  )
  assert.equal(mapped.defaultBranch, "")
  assert.deepEqual(nodeHeaders("remote-dev"), { "X-Vantaloom-Node-Id": "remote-dev" })
})

test("GitCommitLogStreamer: surfaces mid-pagination errors without faking total === loaded (100%)", async () => {
  const toasted: string[] = []
  let callCount = 0

  const rpc = {
    async listGitCommits() {
      callCount += 1
      if (callCount === 1) {
        return create(ListGitCommitsResponseSchema, {
          commits: [
            create(GitCommitItemSchema, { hash: "c1", shortHash: "c1", subject: "First" }),
            create(GitCommitItemSchema, { hash: "c2", shortHash: "c2", subject: "Second" }),
          ],
          pageMeta: create(PageMetaSchema, {
            totalCount: 5000n,
            hasMore: true,
            nextCursor: "cursor-2",
          }),
        })
      }
      throw new Error("stream timeout at page 2")
    },
  } as unknown as GitReposRpcClient

  const streamer = new GitCommitLogStreamer({
    isConnected: () => true,
    isKnownRepo: () => true,
    nodeForRepo: () => "remote-git",
    rpc: () => rpc,
    toastError: (msg) => toasted.push(msg),
    emit: () => {},
  })

  await streamer.fetchLog("repo-1")
  const commits = streamer.log("repo-1")
  const progress = streamer.logProgress("repo-1")

  assert.equal(commits.length, 2)
  assert.equal(progress.loading, false)
  assert.equal(progress.loaded, 2)
  // Must NOT fake total === 2 (100% loaded) when 5,000 commits exist on server!
  assert.equal(progress.total, 5000)
  assert.match(progress.error ?? "", /stream timeout at page 2/)
  assert.equal(toasted.length, 1)
})

test("GitReposCore: re-registers the current workspace when the Git plugin restarts", async () => {
  let registered = false
  let containsRepo = true
  let scans = 0
  let reads = 0
  const toasts: string[] = []
  const rpc = {
    async scanGitRepos(req: { target?: { nodeId?: string }; folders: Array<{ path: string }> }) {
      assert.equal(req.target?.nodeId, "node-b")
      assert.deepEqual(req.folders.map((folder) => folder.path), ["/srv/app"])
      scans++
      registered = containsRepo
      return create(ScanGitReposResponseSchema, {
        state: GitScanState.READY,
        repos: containsRepo ? [create(GitRepoItemSchema, { id: "repo", path: "/srv/app" })] : [],
      })
    },
    async listGitCommits(req: { target?: { nodeId?: string }; repoId: string }) {
      assert.equal(req.target?.nodeId, "node-b")
      assert.equal(req.repoId, "repo")
      reads++
      if (!registered) throw new ConnectError("git-repos: repository not registered", Code.NotFound)
      return create(ListGitCommitsResponseSchema, {
        commits: [create(GitCommitItemSchema, { hash: "commit" })],
      })
    },
    async getGitStatus() {
      if (!registered) throw new ConnectError("git-repos: repository not registered", Code.NotFound)
      return create(GetGitStatusResponseSchema, { exists: true, head: "commit" })
    },
    async listGitBranches() {
      return create(ListGitBranchesResponseSchema)
    },
  } as unknown as GitReposRpcClient
  const core = new GitReposCore({
    isLiveConn: () => true,
    rpc: () => rpc,
    workspaceFiles: {
      roots: () => [{ id: "root", name: "app", displayPath: "/srv/app", machine: "node-b" }],
      gitChanges: () => [],
      allBoundRootsSignature: () => "",
    },
    normalizeNodeId: (id) => id || "local",
    machineOfConversation: () => "local",
    toastError: (msg) => toasts.push(msg),
  })
  const id = "node-b:repo"
  await core.fetchScan("conversation", false, false)
  await core.logStreamer.fetchLog(id)
  assert.equal(reads, 1)
  assert.equal(core.log(id)[0]?.hash, "commit")

  registered = false
  await Promise.all([core.logStreamer.fetchLog(id, true), core.queries.fetchStatus(id, true)])
  assert.equal(scans, 2)
  assert.equal(reads, 3)
  assert.equal(core.log(id)[0]?.hash, "commit")
  assert.equal(core.status(id)?.head, "commit")
  assert.deepEqual(toasts, [])

  // An absent repository cannot be restored and must stop receiving background reads.
  registered = false
  containsRepo = false
  await core.logStreamer.fetchLog(id, true)
  assert.equal(scans, 3)
  assert.equal(reads, 4)
  assert.equal(toasts.length, 1)
  assert.equal(core.knownRepoIds.has(id), false)
  await core.logStreamer.fetchLog(id, true)
  assert.equal(reads, 4)
})

test("GitReposCore: other not-found errors and changed roots never trigger registration", async () => {
  let path = "/workspace"
  let scans = 0
  let reads = 0
  const rpc = {
    async scanGitRepos() {
      scans++
      return create(ScanGitReposResponseSchema, {
        state: GitScanState.READY,
        repos: [create(GitRepoItemSchema, { id: "repo", path })],
      })
    },
    async listGitCommits() {
      reads++
      if (reads === 1) throw new ConnectError("commit missing", Code.NotFound)
      path = "/other"
      throw new ConnectError("git-repos: repository not registered", Code.NotFound)
    },
  } as unknown as GitReposRpcClient
  const core = new GitReposCore({
    isLiveConn: () => true,
    rpc: () => rpc,
    workspaceFiles: {
      roots: () => [{ id: "root", name: "app", displayPath: path, machine: "local" }],
      gitChanges: () => [],
      allBoundRootsSignature: () => "",
    },
    normalizeNodeId: (id) => id || "local",
    machineOfConversation: () => "local",
    toastError: () => {},
  })
  await core.fetchScan("conversation", false, false)
  await core.logStreamer.fetchLog("repo")
  assert.match(core.logProgress("repo").error ?? "", /commit missing/)
  await core.logStreamer.fetchLog("repo", true)
  assert.match(core.logProgress("repo").error ?? "", /repository not registered/)
  assert.equal(scans, 1)
  assert.equal(reads, 2)
})

test("GitRepoQueryCache: never poisons status/diff/detail caches on transient RPC failures", async () => {
  let fail = true
  const rpc = {
    async getGitStatus() {
      if (fail) throw new Error("transient failure")
      return create(GetGitStatusResponseSchema, {
        exists: true,
        branch: "feat/clean",
        head: "1234567",
      })
    },
  } as unknown as GitReposRpcClient

  const cache = new GitRepoQueryCache({
    isConnected: () => true,
    isKnownRepo: () => true,
    nodeForRepo: () => "local",
    rpc: () => rpc,
    emit: () => {},
  })

  await cache.fetchStatus("repo-1")
  assert.equal(cache.status("repo-1"), undefined)

  // Once transient error clears (e.g. workspace update / rescan), status loads cleanly
  fail = false
  cache.clearTransientErrors()
  await cache.fetchStatus("repo-1")
  assert.equal(cache.status("repo-1")?.branch, "feat/clean")
})

test("computeWorkspaceGitSignature & scanConversationGitNodes: live Git signature per convId (never roots(null)), X-Vantaloom-Node-Id, and fail-fast scan errors", async () => {
  const rootsCalls: Array<string | null> = []
  let fileAdditions = 3

  const workspaceFiles = {
    roots(conversationId: string | null) {
      rootsCalls.push(conversationId)
      if (!conversationId) return [] // roots(null) always returns []!
      if (conversationId === "conv-a") {
        return [{ id: "root-a", name: "app", displayPath: "/srv/app", machine: "remote-gpu", kind: "git" as const }]
      }
      return []
    },
    gitChanges(rootId: string) {
      if (rootId === "root-a") {
        return [{ path: "src/main.ts", status: "modified" as const, additions: fileAdditions, deletions: 1 }]
      }
      return []
    },
    allBoundRootsSignature: () => "conv-a:root-a",
  }

  const sig1 = computeWorkspaceGitSignature(workspaceFiles, ["conv-a"])
  assert.deepEqual(rootsCalls, ["conv-a"])
  assert.ok(sig1.includes("root-a@remote-gpu[modified:src/main.ts:3:1]"))

  fileAdditions = 9
  const sig2 = computeWorkspaceGitSignature(workspaceFiles, ["conv-a"])
  assert.notEqual(sig1, sig2)

  // scanConversationGitNodes routes remote node via X-Vantaloom-Node-Id and returns failed on RPC error
  const seenHeaders: Array<Record<string, string> | undefined> = []
  const failingRpc = {
    async scanGitRepos(_req: unknown, opts?: { headers?: Record<string, string> }) {
      seenHeaders.push(opts?.headers)
      throw new Error("remote node offline")
    },
  } as unknown as GitReposRpcClient

  const failed = await scanConversationGitNodes({
    conversationId: "conv-a",
    conversationMachine: "remote-gpu",
    roots: workspaceFiles.roots("conv-a"),
    forceRescan: false,
    rpc: failingRpc,
  })
  assert.deepEqual(seenHeaders, [{ "X-Vantaloom-Node-Id": "remote-gpu" }])
  assert.equal(failed.scan.state, "failed")
  if (failed.scan.state === "failed") {
    assert.match(failed.scan.message, /remote node offline/)
  }
})

test("HIGH-4: GitReposCore qualifies remote repo.id so identical /srv/app wire repo.ids on local and node-b coexist with isolated status, branches, diffs, and logs", async () => {
  const SHARED_WIRE_REPO_ID = "repo-srv-app-12345678"
  const LOCAL_CANONICAL = "node-self-aabbccddeeff"
  const normalizeNodeId = (id?: string) => {
    const clean = id?.trim() || "local"
    return clean === "local" || clean === LOCAL_CANONICAL ? "local" : clean
  }

  assert.equal(qualifyFrontendRepoId("local", SHARED_WIRE_REPO_ID), SHARED_WIRE_REPO_ID)
  assert.equal(qualifyFrontendRepoId("node-b", SHARED_WIRE_REPO_ID), `node-b:${SHARED_WIRE_REPO_ID}`)
  assert.deepEqual(splitQualifiedRepoId(`node-b:${SHARED_WIRE_REPO_ID}`), {
    nodeId: "node-b",
    serverRepoId: SHARED_WIRE_REPO_ID,
  })

  const statusWireCalls: Array<{ nodeId: string; repoId: string; header?: string }> = []
  const diffWireCalls: Array<{ nodeId: string; repoId: string; header?: string }> = []
  const logWireCalls: Array<{ nodeId: string; repoId: string; header?: string }> = []

  const rpc = {
    async scanGitRepos(
      req: { target?: { nodeId?: string }; folders?: Array<{ workspaceRootId: string }> },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = opts?.headers?.["X-Vantaloom-Node-Id"] ?? req.target?.nodeId ?? "local"
      return create(ScanGitReposResponseSchema, {
        state: GitScanState.READY,
        repos: [
          create(GitRepoItemSchema, {
            id: SHARED_WIRE_REPO_ID,
            name: "app",
            path: "/srv/app",
            folder: "/srv/app",
            workspaceRoot: req.folders?.[0]?.workspaceRootId ?? "",
          }),
        ],
        scannedAtUnixMs: BigInt(nodeId === "node-b" ? 2000 : 1000),
      })
    },
    async getGitStatus(
      req: { target?: { nodeId?: string }; repoId: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = req.target?.nodeId ?? "local"
      statusWireCalls.push({ nodeId, repoId: req.repoId, header: opts?.headers?.["X-Vantaloom-Node-Id"] })
      return create(GetGitStatusResponseSchema, {
        exists: true,
        branch: nodeId === "node-b" ? "remote/feature" : "local/main",
        head: nodeId === "node-b" ? "bbb2222" : "aaa1111",
      })
    },
    async listGitBranches(
      req: { target?: { nodeId?: string }; repoId: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = opts?.headers?.["X-Vantaloom-Node-Id"] ?? req.target?.nodeId ?? "local"
      assert.equal(req.repoId, SHARED_WIRE_REPO_ID)
      return create(ListGitBranchesResponseSchema, {
        branches: [
          create(GitBranchItemSchema, {
            name: nodeId === "node-b" ? "remote/feature" : "local/main",
            current: true,
          }),
        ],
      })
    },
    async getGitWorkingDiff(
      req: { target?: { nodeId?: string }; repoId: string; path: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = req.target?.nodeId ?? "local"
      diffWireCalls.push({ nodeId, repoId: req.repoId, header: opts?.headers?.["X-Vantaloom-Node-Id"] })
      return create(GetGitWorkingDiffResponseSchema, {
        exists: true,
        diff: nodeId === "node-b" ? "+remote diff" : "+local diff",
      })
    },
    async getGitCommitDiff(
      req: { target?: { nodeId?: string }; repoId: string; hash: string; path: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = opts?.headers?.["X-Vantaloom-Node-Id"] ?? req.target?.nodeId ?? "local"
      assert.equal(req.repoId, SHARED_WIRE_REPO_ID)
      return create(GetGitCommitDiffResponseSchema, {
        exists: true,
        diff: nodeId === "node-b" ? `+commit ${req.hash} on node-b` : `+commit ${req.hash} on local`,
      })
    },
    async listGitCommits(
      req: { target?: { nodeId?: string }; repoId: string },
      opts?: { headers?: Record<string, string> }
    ) {
      const nodeId = req.target?.nodeId ?? "local"
      logWireCalls.push({ nodeId, repoId: req.repoId, header: opts?.headers?.["X-Vantaloom-Node-Id"] })
      return create(ListGitCommitsResponseSchema, {
        commits: [
          create(GitCommitItemSchema, {
            hash: nodeId === "node-b" ? "rem-c1" : "loc-c1",
            shortHash: nodeId === "node-b" ? "rem-c1" : "loc-c1",
            subject: nodeId === "node-b" ? "Remote commit" : "Local commit",
          }),
        ],
        pageMeta: create(PageMetaSchema, { totalCount: 1n, hasMore: false }),
      })
    },
  } as unknown as GitReposRpcClient

  const core = new GitReposCore({
    isLiveConn: () => true,
    rpc: () => rpc,
    workspaceFiles: {
      roots: () => [
        { id: "ws-app-1234", name: "app", displayPath: "/srv/app" },
        { id: "node-b:ws-app-1234", name: "app", displayPath: "/srv/app", machine: "node-b" },
      ],
      gitChanges: () => [],
      allBoundRootsSignature: () => "sig",
    },
    normalizeNodeId,
    machineOfConversation: () => LOCAL_CANONICAL,
    toastError: (msg) => {
      throw new Error(`Unexpected toastError: ${msg}`)
    },
  })

  await core.fetchScan("conv-multi", false)
  await new Promise((r) => setTimeout(r, 20))

  const scan = core.scan("conv-multi")
  assert.equal(scan.state, "ready")
  if (scan.state !== "ready") return
  assert.equal(scan.repos.length, 2)

  const localRepo = scan.repos.find((r) => r.workspaceRoot === "ws-app-1234")!
  const remoteRepo = scan.repos.find((r) => r.workspaceRoot === "node-b:ws-app-1234")!
  assert.ok(localRepo)
  assert.ok(remoteRepo)

  // Local repo.id stays 100% unchanged; remote repo.id is qualified
  assert.equal(localRepo.id, SHARED_WIRE_REPO_ID)
  assert.equal(remoteRepo.id, `node-b:${SHARED_WIRE_REPO_ID}`)

  // Query status, branches, workingDiff, commitDiff, and log on BOTH repos without overwriting or cross-contaminating
  await Promise.all([
    core.queries.fetchStatus(localRepo.id, true),
    core.queries.fetchStatus(remoteRepo.id, true),
    core.queries.fetchBranches(localRepo.id, true),
    core.queries.fetchBranches(remoteRepo.id, true),
    core.queries.fetchWorkingDiff(localRepo.id, "main.ts", true),
    core.queries.fetchWorkingDiff(remoteRepo.id, "main.ts", true),
    core.queries.fetchCommitDiff(localRepo.id, "h1", "main.ts", true),
    core.queries.fetchCommitDiff(remoteRepo.id, "h1", "main.ts", true),
    core.logStreamer.fetchLog(localRepo.id, true),
    core.logStreamer.fetchLog(remoteRepo.id, true),
  ])

  assert.equal(core.status(localRepo.id)?.branch, "local/main")
  assert.equal(core.status(remoteRepo.id)?.branch, "remote/feature")
  assert.equal(core.branches(localRepo.id)[0]?.name, "local/main")
  assert.equal(core.branches(remoteRepo.id)[0]?.name, "remote/feature")
  assert.equal(core.workingDiff(localRepo.id, "main.ts"), "+local diff")
  assert.equal(core.workingDiff(remoteRepo.id, "main.ts"), "+remote diff")
  assert.equal(core.commitDiff(localRepo.id, "h1", "main.ts"), "+commit h1 on local")
  assert.equal(core.commitDiff(remoteRepo.id, "h1", "main.ts"), "+commit h1 on node-b")
  assert.equal(core.log(localRepo.id)[0]?.hash, "loc-c1")
  assert.equal(core.log(remoteRepo.id)[0]?.hash, "rem-c1")

  // Every wire call sent raw serverRepoId to the exact target node
  assert.ok(statusWireCalls.some((c) => c.nodeId === "local" && c.repoId === SHARED_WIRE_REPO_ID && !c.header))
  assert.ok(statusWireCalls.some((c) => c.nodeId === "node-b" && c.repoId === SHARED_WIRE_REPO_ID && c.header === "node-b"))
  assert.ok(diffWireCalls.some((c) => c.nodeId === "local" && c.repoId === SHARED_WIRE_REPO_ID && !c.header))
  assert.ok(diffWireCalls.some((c) => c.nodeId === "node-b" && c.repoId === SHARED_WIRE_REPO_ID && c.header === "node-b"))
  assert.ok(logWireCalls.some((c) => c.nodeId === "local" && c.repoId === SHARED_WIRE_REPO_ID && !c.header))
  assert.ok(logWireCalls.some((c) => c.nodeId === "node-b" && c.repoId === SHARED_WIRE_REPO_ID && c.header === "node-b"))
})
