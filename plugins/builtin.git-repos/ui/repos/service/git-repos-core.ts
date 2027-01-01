import { Code, ConnectError } from "@connectrpc/connect"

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
      withRegistration: (repoId, read) => this.withRegistration(repoId, read),
      emit: () => this.emit(),
    })

    this.logStreamer = new GitCommitLogStreamer({
      isConnected: () => this.deps.isLiveConn(),
      isKnownRepo: (repoId) => this.knownRepoIds.has(repoId),
      nodeForRepo: (repoId) => this.resolveRepoTarget(repoId).nodeId,
      serverRepoIdForRepo: (repoId) => this.resolveRepoTarget(repoId).serverRepoId,
      rpc: () => this.deps.rpc(),
      withRegistration: (repoId, read) => this.withRegistration(repoId, read),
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
    this.inflightScans.clear()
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

  private async withRegistration<T>(repoId: string, read: () => Promise<T>): Promise<T> {
    const { nodeId, serverRepoId } = this.resolveRepoTarget(repoId)
    const registration = [...this.scans].find(([, scan]) =>
      scan.state === "ready" && scan.repos.some((repo) => repo.id === repoId)
    )
    const owner = registration?.[0]
    const folderSig = owner === undefined ? undefined : this.scanFolderSig.get(owner)
    try {
      return await read()
    } catch (error) {
      if (!(error instanceof ConnectError) || error.code !== Code.NotFound ||
          error.rawMessage !== "git-repos: repository not registered" || owner === undefined ||
          !this.deps.isLiveConn() || this.scanFolderSig.get(owner) !== folderSig ||
          this.folderSigOf(owner) !== folderSig) throw error

      // The plugin can restart independently of the workbench connection.
      // Register again through the current workspace scan, using the same machine and repo ID.
      if (this.scans.get(owner) === registration?.[1]) {
        await this.fetchScan(owner, true, false)
      }
      const scan = this.scans.get(owner)
      const current = this.repoMetaById.get(repoId)
      if (!this.deps.isLiveConn() || this.folderSigOf(owner) !== folderSig || scan?.state !== "ready" ||
          !scan.repos.some((repo) => repo.id === repoId) ||
          current?.nodeId !== nodeId || current.serverRepoId !== serverRepoId) throw error
      return read()
    }
  }

  fetchScan(conversationId: string, forceRescan: boolean, prefetch = true): Promise<void> {
    const folderSig = this.folderSigOf(conversationId)
    const active = this.inflightScans.get(conversationId)
    if (active && this.scanFolderSig.get(conversationId) === folderSig) return active
    const convMachine = this.deps.machineOfConversation(conversationId)
    const roots = this.deps.workspaceFiles.roots(conversationId)
    this.scanFolderSig.set(conversationId, folderSig)
    this.lastWsGitSig = this.computeWorkspaceGitSig()

    const p = scanConversationGitNodes({
      conversationId,
      conversationMachine: convMachine,
      roots,
      forceRescan,
      rpc: this.deps.rpc(),
      normalizeNodeId: (id) => this.deps.normalizeNodeId(id),
    }).then(({ scan, repoNodes }) => {
      if (this.inflightScans.get(conversationId) !== p || this.folderSigOf(conversationId) !== folderSig) return
      this.inflightScans.delete(conversationId)
      this.scans.set(conversationId, scan)
      const activeIds = new Set<string>()
      for (const entry of this.scans.values()) {
        if (entry.state === "ready") {
          for (const repo of entry.repos) activeIds.add(repo.id)
        }
      }
      for (const repoId of this.knownRepoIds) {
        if (activeIds.has(repoId)) continue
        this.knownRepoIds.delete(repoId)
        this.repoMetaById.delete(repoId)
      }
      for (const { repo, nodeId, serverRepoId } of repoNodes) {
        this.knownRepoIds.add(repo.id)
        this.repoMetaById.set(repo.id, { nodeId, serverRepoId })
      }
      if (prefetch && scan.state === "ready" && scan.repos[0]) {
        void this.queries.fetchStatus(scan.repos[0].id)
        void this.logStreamer.fetchLog(scan.repos[0].id)
        void this.queries.fetchBranches(scan.repos[0].id)
      }
      this.lastWsGitSig = this.computeWorkspaceGitSig()
      this.emit()
    }).finally(() => {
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
