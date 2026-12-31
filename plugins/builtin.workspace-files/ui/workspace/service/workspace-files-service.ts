import { WorkspaceFilesService as WorkspaceFilesRpcService } from "@vantaloom/contracts"
import { toast } from "@vantaloom/ui/components/sonner"
import { type Context, Service } from "@vantaloom/workbench-kernel"

import {
  type FileChange,
  type FileContent,
  type FileDiff,
  type FileDiffOptions,
  type FileEntry,
  type FileVersion,
  type GitChangeScope,
  WORKSPACE_FILES_SERVICE,
  type WorkspaceFilesService,
  type WorkspaceLoadStatus,
  type WorkspaceRoot,
} from "../../modules/workspace-files/api"
import type { WorkspaceRpcClient } from "./file-read-cache"
import { WorkspaceFilesCore } from "./workspace-files-core"

/**
 * Live `WorkspaceFilesService` (`core.workspace-files`).
 * Zero mock/offline fabrication: fail-fast on disconnect or RPC errors,
 * supports remote `machine://<nodeId>/...` workspace roots via `X-Vantaloom-Node-Id`
 * with collision-free qualified frontend root IDs, and maintains exponential-backoff
 * auto-reconnect on `WatchWorkspace` streams.
 */
export class WorkspaceFilesServiceImpl extends Service implements WorkspaceFilesService {
  static provide = WORKSPACE_FILES_SERVICE

  private syncedKey: string | null = null
  private readonly core: WorkspaceFilesCore

  constructor(ctx: Context) {
    super(ctx, WORKSPACE_FILES_SERVICE)

    this.core = new WorkspaceFilesCore({
      isLiveV3: () => this.isLiveV3(),
      rpc: () => this.rpc(),
      normalizeNodeId: (nodeId) => this.normalizeNode(nodeId),
      conversationNodeId: (conversationId) => this.conversationNodeId(conversationId),
      subscribeRootsTopic: (cleanNode, onConversationChanged) =>
        this.ctx.backend.forNode(cleanNode).subscribeTopic<{ conversationId?: string }>(
          "workspace-files.roots",
          (ev) => {
            const convId = typeof ev.data?.conversationId === "string" ? ev.data.conversationId.trim() : ""
            if (convId) onConversationChanged(convId)
          }
        ),
      recordAudit: (action) => this.ctx.shell?.record("files", action),
      toastError: (msg) => {
        toast.error(msg)
      },
    })

    const syncConn = () => {
      const conn = this.ctx.backend.getConnectionSnapshot()
      if (!conn.connected || conn.wireMode !== "connect-v1") {
        if (this.syncedKey !== null) {
          this.syncedKey = null
          this.core.onDisconnected()
        }
        return
      }
      const key = `${conn.bootId ?? "v3"}:${conn.lastConnectedAtMs ?? 0}`
      if (this.syncedKey === key) return
      this.syncedKey = key
      this.core.resetCaches()
      void this.core.bootstrapRoots()
    }

    const unsubConn = this.ctx.backend.subscribeConnection(syncConn)
    this.core.ensureRootsTopicSubscribed("local")
    syncConn()

    this.ctx.effect(
      () => () => {
        unsubConn()
        this.core.dispose()
      },
      "workspaceFiles.live"
    )
  }

  private isLiveV3(): boolean {
    const conn = this.ctx.backend.getConnectionSnapshot()
    return conn.connected && conn.wireMode === "connect-v1"
  }

  private rpc(): WorkspaceRpcClient {
    return this.ctx.backend.transport.client(WorkspaceFilesRpcService)
  }

  private normalizeNode(nodeId?: string): string {
    return this.ctx.backend?.normalizeNodeId
      ? this.ctx.backend.normalizeNodeId(nodeId)
      : (nodeId?.trim() || "local")
  }

  private conversationNodeId(conversationId: string): string {
    if (!conversationId) return "local"
    try {
      const raw =
        this.ctx.conversations?.list?.().find((c) => c.id === conversationId)?.machine ??
        this.ctx.conversations?.get?.(conversationId)?.record?.machine
      return this.normalizeNode(raw)
    } catch {
      return "local"
    }
  }

  subscribe = (listener: () => void): (() => void) => this.core.subscribe(listener)
  roots = (conversationId: string | null): readonly WorkspaceRoot[] => this.core.roots(conversationId)
  ensureRoots = (conversationId: string | null): Promise<readonly WorkspaceRoot[]> => this.core.ensureRoots(conversationId)
  allBoundRootsSignature = (): string => this.core.allBoundRootsSignature()
  syncConversationRoots = (conversationId: string, folderUris: readonly string[], ownerNodeId?: string): void =>
    this.core.syncConversationRoots(conversationId, folderUris, ownerNodeId)
  list = (rootId: string, dir: string): readonly FileEntry[] | undefined => this.core.list(rootId, dir)
  search = (rootId: string, query: string, limit = 30): Promise<readonly FileEntry[]> =>
    this.core.search(rootId, query, limit)
  read = (rootId: string, path: string, versionId?: string): FileContent | undefined =>
    this.core.read(rootId, path, versionId)
  versions = (rootId: string, path: string): readonly FileVersion[] => this.core.versions(rootId, path)
  fileDiff = (rootId: string, path: string, scope: GitChangeScope, options?: FileDiffOptions): FileDiff | undefined =>
    this.core.fileDiff(rootId, path, scope, options)
  gitChanges = (rootId: string, scope: GitChangeScope): readonly FileChange[] => this.core.gitChanges(rootId, scope)
  isBootstrapping = (): boolean => this.core.isBootstrapping()
  isDirLoading = (rootId: string, dir: string): boolean => this.core.isDirLoading(rootId, dir)
  directoryError = (rootId: string, dir: string) => this.core.directoryError(rootId, dir)
  fileError = (rootId: string, path: string, versionId?: string) => this.core.fileError(rootId, path, versionId)
  diffError = (rootId: string, path: string, scope: GitChangeScope) => this.core.diffError(rootId, path, scope)
  versionsStatus = (rootId: string, path: string): WorkspaceLoadStatus => this.core.versionsStatus(rootId, path)
  contentStatus = (rootId: string, path: string, versionId?: string): WorkspaceLoadStatus =>
    this.core.contentStatus(rootId, path, versionId)
  diffStatus = (
    rootId: string,
    path: string,
    scope: GitChangeScope,
    options?: FileDiffOptions
  ): WorkspaceLoadStatus => this.core.diffStatus(rootId, path, scope, options)
  isGitChangesLoading = (rootId: string, scope: GitChangeScope): boolean => this.core.isGitChangesLoading(rootId, scope)
  createFile = (rootId: string, dir: string, name: string): void => this.core.createFile(rootId, dir, name)
  createFolder = (rootId: string, dir: string, name: string): void => this.core.createFolder(rootId, dir, name)
  rename = (rootId: string, path: string, newName: string): void => this.core.rename(rootId, path, newName)
  remove = (rootId: string, paths: readonly string[]): void => this.core.remove(rootId, paths)
  move = (rootId: string, paths: readonly string[], targetDir: string): void => this.core.move(rootId, paths, targetDir)
  write = (rootId: string, path: string, text: string): Promise<void> => this.core.write(rootId, path, text)
}
