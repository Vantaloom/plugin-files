import { GitReposService as GitReposRpcService } from "@vantaloom/contracts"
import { toast } from "@vantaloom/ui/components/sonner"
import { type Context, Service } from "@vantaloom/workbench-kernel"

import {
  GIT_REPOS_SERVICE,
  type GitBranch,
  type GitCommit,
  type GitCommitDetail,
  type GitLogProgress,
  type GitReposService,
  type GitScan,
  type GitStatus,
} from "../../modules/git-repos/api"
import { GitReposCore } from "./git-repos-core"
import type { GitReposRpcClient } from "./proto-mappers"

/**
 * Live `GitReposService` (`core.git-repos`).
 * Zero fake/offline repository responses:
 *  - Returns `{ state: "failed", message }` when disconnected or RPC fails
 *  - Routes remote conversations / workspace roots via `X-Vantaloom-Node-Id` with
 *    collision-free qualified frontend repository IDs
 *  - Computes live Git auto-refresh signatures across all active `scans.keys()` conversation roots
 */
export class GitReposServiceImpl extends Service implements GitReposService {
  static provide = GIT_REPOS_SERVICE

  private syncedKey: string | null = null
  private readonly core: GitReposCore

  constructor(ctx: Context) {
    super(ctx, GIT_REPOS_SERVICE)

    this.core = new GitReposCore({
      isLiveConn: () => this.isLiveConn(),
      rpc: () => this.rpc(),
      workspaceFiles: this.ctx.workspaceFiles,
      normalizeNodeId: (id) => this.normalizeNode(id),
      machineOfConversation: (convId) => this.machineOf(convId),
      toastError: (msg) => {
        toast.error(msg)
      },
    })

    const syncConn = () => {
      const conn = this.ctx.backend.getConnectionSnapshot()
      if (!conn.connected || conn.wireMode !== "connect-v1") {
        if (this.syncedKey !== null) {
          this.syncedKey = null
          this.core.emit()
        }
        return
      }
      const key = `${conn.bootId ?? "v3"}:${conn.lastConnectedAtMs ?? 0}`
      if (this.syncedKey === key) return
      this.syncedKey = key
      this.core.clearAllCaches()
      this.core.emit()
    }

    const unsubConn = this.ctx.backend.subscribeConnection(syncConn)
    const unsubWs = this.ctx.workspaceFiles.subscribe(() => {
      this.core.handleWorkspaceFilesChanged()
    })
    syncConn()

    this.ctx.effect(
      () => () => {
        unsubConn()
        unsubWs()
      },
      "gitRepos.live"
    )
  }

  private normalizeNode(nodeId?: string): string {
    return this.ctx.backend?.normalizeNodeId
      ? this.ctx.backend.normalizeNodeId(nodeId)
      : (nodeId?.trim() || "local")
  }

  private isLiveConn(): boolean {
    const conn = this.ctx.backend.getConnectionSnapshot()
    return conn.connected && conn.wireMode === "connect-v1"
  }

  private machineOf(conversationId: string): string {
    try {
      const m = this.ctx.conversations.get(conversationId)?.record?.machine
      return this.normalizeNode(m)
    } catch {
      return "local"
    }
  }

  private rpc(): GitReposRpcClient {
    return this.ctx.backend.transport.client(GitReposRpcService)
  }

  subscribe = (listener: () => void): (() => void) => this.core.subscribe(listener)
  scan = (conversationId: string): GitScan => this.core.scan(conversationId)
  rescan = (conversationId: string): void => this.core.rescan(conversationId)
  status = (repoId: string): GitStatus | undefined => this.core.status(repoId)
  isStatusLoading = (repoId: string): boolean => this.core.isStatusLoading(repoId)
  log = (repoId: string): readonly GitCommit[] => this.core.log(repoId)
  logProgress = (repoId: string): GitLogProgress => this.core.logProgress(repoId)
  branches = (repoId: string): readonly GitBranch[] => this.core.branches(repoId)
  isBranchesLoading = (repoId: string): boolean => this.core.isBranchesLoading(repoId)
  commit = (repoId: string, hash: string): GitCommitDetail | undefined => this.core.commit(repoId, hash)
  isCommitLoading = (repoId: string, hash: string): boolean => this.core.isCommitLoading(repoId, hash)
  commitDiff = (repoId: string, hash: string, path: string): string | undefined =>
    this.core.commitDiff(repoId, hash, path)
  isCommitDiffLoading = (repoId: string, hash: string, path: string): boolean =>
    this.core.isCommitDiffLoading(repoId, hash, path)
  workingDiff = (repoId: string, path: string): string | undefined => this.core.workingDiff(repoId, path)
  isWorkingDiffLoading = (repoId: string, path: string): boolean => this.core.isWorkingDiffLoading(repoId, path)
}
