import type { WorkspaceRoot } from "../../../../builtin.workspace-files/ui/modules/workspace-files/api"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import type {
  GitBranch,
  GitCommit,
  GitCommitDetail,
  GitLogProgress,
  GitReposService,
  GitScan,
  GitStatus,
} from "../../modules/git-repos/api"
import { NS } from "../i18n"
import { GitCommitLogStreamer } from "./commit-log-streamer"
import { type GitReposRpcClient, type RepoTargetMeta, splitQualifiedRepoId } from "./proto-mappers"
import { GitRepoQueryCache } from "./repo-query-cache"
import {
  computeWorkspaceGitSignature,
  scanConversationGitNodes,
  type WorkspaceGitReader,
} from "./workspace-git-scanner"

export const SCANNING: GitScan = Object.freeze({ state: "scanning" })

export interface GitReposCoreDeps {
  isLiveConn: () => boolean
  rpc: () => GitReposRpcClient
  workspaceFiles: WorkspaceGitReader & { roots(conversationId: string | null): readonly WorkspaceRoot[] }
  normalizeNodeId: (nodeId?: string) => string
  machineOfConversation: (conversationId: string) => string
  toastError: (message: string) => void
}

export class GitReposCore implements GitReposService {
  private readonly listeners = new Set<() => void>()

  readonly scans = new Map<string, GitScan>()
  private readonly scanFolderSig = new Map<string, string>()
  private readonly inflightScans = new Map<string, Promise<void>>()
  private disconnectedScanCache: { message: string; scan: GitScan } | null = null

  readonly knownRepoIds = new Set<string>()
  readonly repoMetaById = new Map<string, RepoTargetMeta>()
  private lastWsGitSig = ""

  readonly queries: GitRepoQueryCache
  readonly logStreamer: GitCommitLogStreamer
  private readonly deps: GitReposCoreDeps

  constructor(deps: GitReposCoreDeps) {
    this.deps = deps

    this.queries = new GitRepoQueryCache({
      isConnected: () => this.deps.isLiveConn(),
      isKnownRepo: (repoId) => this.knownRepoIds.has(repoId),
      nodeForRepo: (repoId) => this.resolveRepoTarget(repoId).nodeId,
      serverRepoIdForRepo: (repoId) => this.resolveRepoTarget(repoId).serverRepoId,
      rpc: () => this.deps.rpc(),
      emit: () => this.emit(),
    })

    this.logStreamer = new GitCommitLogStreamer({
      isConnected: () => this.deps.isLiveConn(),
      isKnownRepo: (repoId) => this.knownRepoIds.has(repoId),
      nodeForRepo: (repoId) => this.resolveRepoTarget(repoId).nodeId,
      serverRepoIdForRepo: (repoId) => this.resolveRepoTarget(repoId).serverRepoId,
      rpc: () => this.deps.rpc(),
      toastError: (msg) => this.deps.toastError(msg),
      emit: () => this.emit(),
    })
  }

  resolveRepoTarget(repoId: string): RepoTargetMeta {
    const registered = this.repoMetaById.get(repoId)
    if (registered) return registered
    const parsed = splitQualifiedRepoId(repoId)
    return {
      nodeId: parsed.nodeId ? this.deps.normalizeNodeId(parsed.nodeId) : "local",
      serverRepoId: parsed.serverRepoId,
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(): void {
    for (const fn of [...this.listeners]) fn()
  }

  clearAllCaches(): void {
    this.scans.clear()
    this.scanFolderSig.clear()
    this.knownRepoIds.clear()
    this.repoMetaById.clear()
    this.queries.clear()
    this.logStreamer.clear()
    this.lastWsGitSig = ""
  }

  handleWorkspaceFilesChanged(): void {
    if (!this.deps.isLiveConn()) return

    for (const convId of [...this.scans.keys()]) {
      const sig = this.folderSigOf(convId)
      if (sig !== this.scanFolderSig.get(convId)) {
        void this.fetchScan(convId, true)
      }
    }

    const gitSig = this.computeWorkspaceGitSig()
    if (gitSig === this.lastWsGitSig) return
    this.lastWsGitSig = gitSig

    this.queries.refreshActiveGitState()
    for (const repoId of this.logStreamer.activeRepoIds()) {
      void this.logStreamer.fetchLog(repoId, true)
    }
    this.emit()
  }

  private disconnectedScan(): GitScan {
    const message = t(NS, "error.disconnected")
    if (!this.disconnectedScanCache || this.disconnectedScanCache.message !== message) {
      this.disconnectedScanCache = {
        message,
        scan: Object.freeze({ state: "failed", message }),
      }
    }
    return this.disconnectedScanCache.scan
  }

  computeWorkspaceGitSig(): string {
    return computeWorkspaceGitSignature(this.deps.workspaceFiles, this.scans.keys())
  }

  private folderSigOf(conversationId: string): string {
    const convMachine = this.deps.machineOfConversation(conversationId)
    const roots = this.deps.workspaceFiles.roots(conversationId)
    return `${convMachine}::${roots.map((r) => `${r.id}@${r.machine ?? convMachine}:${r.displayPath}`).join("|")}`
  }

  fetchScan(conversationId: string, forceRescan: boolean): Promise<void> {
    if (!forceRescan) {
      const active = this.inflightScans.get(conversationId)
      if (active) return active
    }
    const convMachine = this.deps.machineOfConversation(conversationId)
    const roots = this.deps.workspaceFiles.roots(conversationId)
    this.scanFolderSig.set(conversationId, this.folderSigOf(conversationId))
    this.lastWsGitSig = this.computeWorkspaceGitSig()

    const p = (async () => {
      const { scan, repoNodes } = await scanConversationGitNodes({
        conversationId,
        conversationMachine: convMachine,
        roots,
        forceRescan,
        rpc: this.deps.rpc(),
        normalizeNodeId: (id) => this.deps.normalizeNodeId(id),
      })
      for (const { repo, nodeId, serverRepoId } of repoNodes) {
        this.knownRepoIds.add(repo.id)
        this.repoMetaById.set(repo.id, { nodeId, serverRepoId })
      }
      if (scan.state === "ready" && scan.repos[0]) {
        void this.queries.fetchStatus(scan.repos[0].id)
        void this.logStreamer.fetchLog(scan.repos[0].id)
        void this.queries.fetchBranches(scan.repos[0].id)
      }
      this.scans.set(conversationId, scan)
      this.lastWsGitSig = this.computeWorkspaceGitSig()
      this.emit()
    })().finally(() => {
      if (this.inflightScans.get(conversationId) === p) this.inflightScans.delete(conversationId)
    })

    this.inflightScans.set(conversationId, p)
    return p
  }

  scan = (conversationId: string): GitScan => {
    if (!this.deps.isLiveConn()) {
      return this.disconnectedScan()
    }
    const cached = this.scans.get(conversationId)
    if (cached) return cached
    this.scans.set(conversationId, SCANNING)
    void this.fetchScan(conversationId, false)
    return SCANNING
  }

  rescan = (conversationId: string): void => {
    if (!this.deps.isLiveConn()) {
      this.emit()
      return
    }
    this.queries.clearTransientErrors()
    this.scans.set(conversationId, SCANNING)
    this.emit()
    void this.fetchScan(conversationId, true)
  }

  status = (repoId: string): GitStatus | undefined => this.queries.status(repoId)
  isStatusLoading = (repoId: string): boolean => this.queries.isStatusLoading(repoId)
  log = (repoId: string): readonly GitCommit[] => this.logStreamer.log(repoId)
  logProgress = (repoId: string): GitLogProgress => this.logStreamer.logProgress(repoId)
  branches = (repoId: string): readonly GitBranch[] => this.queries.branches(repoId)
  isBranchesLoading = (repoId: string): boolean => this.queries.isBranchesLoading(repoId)
  commit = (repoId: string, hash: string): GitCommitDetail | undefined => this.queries.commit(repoId, hash)
  isCommitLoading = (repoId: string, hash: string): boolean => this.queries.isCommitLoading(repoId, hash)
  commitDiff = (repoId: string, hash: string, path: string): string | undefined =>
    this.queries.commitDiff(repoId, hash, path)
  isCommitDiffLoading = (repoId: string, hash: string, path: string): boolean =>
    this.queries.isCommitDiffLoading(repoId, hash, path)
  workingDiff = (repoId: string, path: string): string | undefined => this.queries.workingDiff(repoId, path)
  isWorkingDiffLoading = (repoId: string, path: string): boolean => this.queries.isWorkingDiffLoading(repoId, path)
}
