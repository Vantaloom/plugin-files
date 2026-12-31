import { create } from "@bufbuild/protobuf"
import {
  ListWorkspaceRootsRequestSchema,
  SearchWorkspacePathsRequestSchema,
  SyncWorkspaceRootsRequestSchema,
  WorkspaceEntryKind,
} from "@vantaloom/contracts"

import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import type {
  FileChange,
  FileContent,
  FileDiff,
  FileDiffOptions,
  FileEntry,
  FileVersion,
  GitChangeScope,
  WorkspaceFilesService,
  WorkspaceLoadStatus,
  WorkspaceRoot,
} from "../../modules/workspace-files/api"
import { NS } from "../i18n"
import { WorkspaceFileMutations } from "./file-mutations"
import {
  EMPTY_ROOTS,
  makeCmdMeta,
  makeTarget,
  mapRoot,
  nodeHeaders,
  parseFolderUri,
  qualifyFrontendRootId,
  type RootTargetMeta,
  splitQualifiedRootId,
  WorkspaceFileReadCache,
  type WorkspaceRpcClient,
} from "./file-read-cache"
import { WorkspaceWatcherManager } from "./workspace-watcher"

export interface WorkspaceFilesCoreDeps {
  isLiveV3: () => boolean
  rpc: () => WorkspaceRpcClient
  normalizeNodeId: (nodeId?: string) => string
  conversationNodeId: (conversationId: string) => string
  subscribeRootsTopic: (cleanNodeId: string, onConversationChanged: (conversationId: string) => void) => () => void
  recordAudit: (action: string) => void
  toastError: (message: string) => void
}

interface PrimableRoot {
  frontendId: string
  serverRootId: string
  nodeId: string
  treeRevision: bigint
  skipGit: boolean
}

export class WorkspaceFilesCore implements WorkspaceFilesService {
  private readonly listeners = new Set<() => void>()
  private bootstrappingRoots = false

  readonly rootsByConv = new Map<string, readonly WorkspaceRoot[]>()
  private readonly ensureInflightByConv = new Map<string, Promise<readonly WorkspaceRoot[]>>()
  private readonly syncedNodesByConv = new Map<string, Set<string>>()
  private readonly syncSeqByConv = new Map<string, number>()
  readonly rootMetaById = new Map<string, RootTargetMeta>()
  private readonly rootsTopicUnsubs = new Map<string, () => void>()

  readonly cache: WorkspaceFileReadCache
  readonly watcher: WorkspaceWatcherManager
  readonly mutations: WorkspaceFileMutations
  private readonly deps: WorkspaceFilesCoreDeps

  constructor(deps: WorkspaceFilesCoreDeps) {
    this.deps = deps

    this.cache = new WorkspaceFileReadCache({
      isConnected: () => this.deps.isLiveV3(),
      rpc: () => this.deps.rpc(),
      nodeForRoot: (rootId) => this.resolveRootTarget(rootId).nodeId,
      serverRootIdForRoot: (rootId) => this.resolveRootTarget(rootId).serverRootId,
      onTreeRevision: (rootId, rev) => this.watcher.updateRevision(rootId, rev),
      emit: () => this.emit(),
    })

    this.watcher = new WorkspaceWatcherManager({
      isConnected: () => this.deps.isLiveV3(),
      rpc: () => this.deps.rpc(),
      nodeForRoot: (rootId) => this.resolveRootTarget(rootId).nodeId,
      serverRootIdForRoot: (rootId) => this.resolveRootTarget(rootId).serverRootId,
      onDelta: (rootId, fullRescan, changedDirs, gitDirty) =>
        this.cache.handleDeltaEvent(rootId, fullRescan, changedDirs, gitDirty),
    })

    this.mutations = new WorkspaceFileMutations({
      isConnected: () => this.deps.isLiveV3(),
      rpc: () => this.deps.rpc(),
      cache: this.cache,
      nodeForRoot: (rootId) => this.resolveRootTarget(rootId).nodeId,
      serverRootIdForRoot: (rootId) => this.resolveRootTarget(rootId).serverRootId,
      recordAudit: (action) => this.deps.recordAudit(action),
      toastError: (msg) => this.deps.toastError(msg),
      emit: () => this.emit(),
    })
  }

  private normalizeNode(nodeId?: string): string {
    return this.deps.normalizeNodeId(nodeId)
  }

  private resolveRootNode(rawRootNodeId: string | undefined, sourceNodeId: string): string {
    const cleanSource = this.normalizeNode(sourceNodeId)
    const raw = rawRootNodeId?.trim() || ""
    return this.normalizeNode(!raw || raw === "local" ? cleanSource : raw)
  }

  resolveRootTarget(rootId: string): RootTargetMeta {
    const registered = this.rootMetaById.get(rootId)
    if (registered) return registered
    const parsed = splitQualifiedRootId(rootId)
    return {
      nodeId: parsed.nodeId ? this.normalizeNode(parsed.nodeId) : "local",
      serverRootId: parsed.serverRootId,
    }
  }

  ensureRootsTopicSubscribed(nodeId: string): void {
    const cleanNode = this.normalizeNode(nodeId)
    if (this.rootsTopicUnsubs.has(cleanNode)) return
    const unsub = this.deps.subscribeRootsTopic(cleanNode, (convId) => {
      if (convId && (this.rootsByConv.has(convId) || this.syncSeqByConv.has(convId))) {
        void this.refreshAuxRoots(convId, cleanNode)
      }
    })
    this.rootsTopicUnsubs.set(cleanNode, unsub)
  }

  dispose(): void {
    for (const unsub of this.rootsTopicUnsubs.values()) unsub()
    this.rootsTopicUnsubs.clear()
    this.watcher.stopAll()
  }

  onDisconnected(): void {
    this.bootstrappingRoots = false
    this.watcher.stopAll()
    this.emit()
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(): void {
    for (const fn of [...this.listeners]) fn()
  }

  resetCaches(): void {
    this.watcher.stopAll()
    this.rootsByConv.clear()
    this.syncedNodesByConv.clear()
    this.syncSeqByConv.clear()
    this.rootMetaById.clear()
    this.cache.reset()
  }

  private isIgnorableRpcError(err: unknown): boolean {
    if (!this.deps.isLiveV3()) return true
    if (
      err instanceof Error &&
      (err.name === "AbortError" || /\babort(?:ed)?\b|\bcancel(?:ed|led)?\b/i.test(err.message))
    ) {
      return true
    }
    return false
  }

  async bootstrapRoots(): Promise<void> {
    this.bootstrappingRoots = true
    this.emit()
    try {
      const res = await this.deps.rpc().listWorkspaceRoots(
        create(ListWorkspaceRootsRequestSchema, {
          target: makeTarget("local"),
        })
      )
      for (const r of res.roots) {
        const effectiveNode = this.resolveRootNode(r.nodeId, "local")
        const frontendId = qualifyFrontendRootId(effectiveNode, r.id)
        this.rootMetaById.set(frontendId, { nodeId: effectiveNode, serverRootId: r.id })
      }
      this.bootstrappingRoots = false
      this.emit()
    } catch {
      this.bootstrappingRoots = false
      this.emit()
    }
  }

  roots = (conversationId: string | null): readonly WorkspaceRoot[] => {
    if (!this.deps.isLiveV3() || !conversationId) {
      return EMPTY_ROOTS
    }
    return this.rootsByConv.get(conversationId) ?? EMPTY_ROOTS
  }

  ensureRoots = async (conversationId: string | null): Promise<readonly WorkspaceRoot[]> => {
    if (!this.deps.isLiveV3() || !conversationId) {
      return EMPTY_ROOTS
    }
    const existing = this.rootsByConv.get(conversationId)
    if (existing !== undefined) {
      return existing
    }
    let pending = this.ensureInflightByConv.get(conversationId)
    if (!pending) {
      pending = this.refreshAuxRoots(conversationId)
        .then(() => this.roots(conversationId))
        .finally(() => {
          this.ensureInflightByConv.delete(conversationId)
        })
      this.ensureInflightByConv.set(conversationId, pending)
    }
    return pending
  }

  allBoundRootsSignature = (): string => {
    if (!this.deps.isLiveV3()) return ""
    const seenRoots = new Map<string, WorkspaceRoot>()
    const convEntries = [...this.rootsByConv.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    const convParts: string[] = []
    for (const [convId, roots] of convEntries) {
      convParts.push(`${convId}=[${roots.map((r) => `${r.id}@${r.machine ?? "local"}:${r.displayPath}`).join(",")}]`)
      for (const r of roots) seenRoots.set(r.id, r)
    }
    const rootParts: string[] = []
    for (const [rootId] of [...seenRoots.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const epoch = this.cache.gitDirtyEpochs.get(rootId) ?? 0
      const changes = this.cache.changesCache.get(`${rootId}::uncommitted`) ?? []
      const changeSig = changes.map((c) => `${c.status}:${c.path}:${c.additions ?? 0}:${c.deletions ?? 0}`).join(",")
      rootParts.push(`${rootId}#${epoch}[${changeSig}]`)
    }
    return `${convParts.join(";")}||${rootParts.join("||")}`
  }

  syncConversationRoots = (conversationId: string, folderUris: readonly string[], ownerNodeId?: string): void => {
    void this.syncConversationRootsAsync(conversationId, folderUris, ownerNodeId)
  }

  async syncConversationRootsAsync(conversationId: string, folderUris: readonly string[], ownerNodeId?: string): Promise<void> {
    if (!conversationId || !this.deps.isLiveV3()) return

    const seq = (this.syncSeqByConv.get(conversationId) ?? 0) + 1
    this.syncSeqByConv.set(conversationId, seq)

    const pathsByNode = new Map<string, string[]>()
    const nodeOrder: string[] = []
    for (const uri of folderUris) {
      const parsed = parseFolderUri(uri)
      if (!parsed) continue
      const targetNode = this.normalizeNode(parsed.nodeId)
      let bucket = pathsByNode.get(targetNode)
      if (!bucket) {
        bucket = []
        pathsByNode.set(targetNode, bucket)
        nodeOrder.push(targetNode)
      }
      bucket.push(parsed.path)
    }

    const prevNodes = this.syncedNodesByConv.get(conversationId)
    if (prevNodes) {
      for (const prevNode of prevNodes) {
        if (!pathsByNode.has(prevNode)) {
          pathsByNode.set(prevNode, [])
          nodeOrder.push(prevNode)
        }
      }
    }
    const convNode = this.normalizeNode(ownerNodeId ?? this.deps.conversationNodeId(conversationId))
    if (!pathsByNode.has(convNode)) {
      pathsByNode.set(convNode, [])
      nodeOrder.unshift(convNode)
    }
    for (const nodeId of nodeOrder) {
      this.ensureRootsTopicSubscribed(nodeId)
    }

    const activeNodes = new Set<string>()
    const perNodeResults = await Promise.all(
      nodeOrder.map(async (nodeId) => {
        const paths = pathsByNode.get(nodeId) ?? []
        const mappedRoots: WorkspaceRoot[] = []
        const rawToPrime: PrimableRoot[] = []
        try {
          const res = await this.deps.rpc().syncWorkspaceRoots(
            create(SyncWorkspaceRootsRequestSchema, {
              meta: makeCmdMeta(nodeId),
              conversationId,
              paths,
            }),
            { headers: nodeHeaders(nodeId) }
          )
          if (paths.length > 0) activeNodes.add(nodeId)
          for (const r of res.roots) {
            const effectiveNode = this.resolveRootNode(r.nodeId, nodeId)
            const mapped = mapRoot({ ...r, nodeId: effectiveNode === "local" ? "" : effectiveNode }, effectiveNode)
            mappedRoots.push(mapped)
            rawToPrime.push({
              frontendId: mapped.id,
              serverRootId: r.id,
              nodeId: effectiveNode,
              treeRevision: r.treeRevision,
              skipGit: Boolean(r.scratchpad || r.agentNative),
            })
          }
        } catch (err) {
          if (paths.length > 0 || prevNodes?.has(nodeId)) {
            activeNodes.add(nodeId)
          }
          if (this.syncSeqByConv.get(conversationId) === seq && !this.isIgnorableRpcError(err)) {
            const message = err instanceof Error ? err.message : String(err)
            this.deps.recordAudit(`同步会话目录失败 (${nodeId}): ${message}`)
            this.deps.toastError(t(NS, "error.syncRoots", { message }))
          }
        }
        return { mappedRoots, rawToPrime }
      })
    )

    if (this.syncSeqByConv.get(conversationId) !== seq || !this.deps.isLiveV3()) {
      return
    }

    const nextRoots: WorkspaceRoot[] = []
    const rawRootsToPrime: PrimableRoot[] = []
    for (const bucket of perNodeResults) {
      nextRoots.push(...bucket.mappedRoots)
      for (const r of bucket.rawToPrime) {
        this.rootMetaById.set(r.frontendId, { nodeId: r.nodeId, serverRootId: r.serverRootId })
        rawRootsToPrime.push(r)
      }
    }

    this.syncedNodesByConv.set(conversationId, activeNodes)
    this.rootsByConv.set(conversationId, nextRoots.length > 0 ? nextRoots : EMPTY_ROOTS)

    const stillBoundRootIds = new Set<string>()
    for (const convRoots of this.rootsByConv.values()) {
      for (const r of convRoots) stillBoundRootIds.add(r.id)
    }
    for (const watchedId of this.watcher.watchedRootIds()) {
      if (!stillBoundRootIds.has(watchedId)) {
        this.watcher.stopRoot(watchedId)
        this.cache.clearErrors(watchedId)
      }
    }

    this.emit()

    for (const r of rawRootsToPrime) {
      this.cache.clearErrors(r.frontendId)
      void this.cache.fetchDir(r.frontendId, "", true)
      if (!r.skipGit) {
        void this.cache.fetchGitChanges(r.frontendId, "uncommitted", true)
      }
      this.watcher.ensureWatch(r.frontendId, r.treeRevision)
    }
  }

  async refreshAuxRoots(conversationId: string, nodeOverride?: string): Promise<void> {
    if (!conversationId || !this.deps.isLiveV3()) return
    const targetNode = nodeOverride ? this.normalizeNode(nodeOverride) : this.deps.conversationNodeId(conversationId)
    this.ensureRootsTopicSubscribed(targetNode)
    try {
      const res = await this.deps.rpc().listWorkspaceRoots(
        create(ListWorkspaceRootsRequestSchema, {
          target: makeTarget(targetNode),
          conversationId,
        }),
        { headers: nodeHeaders(targetNode) }
      )
      if (!this.deps.isLiveV3()) return
      const mapped = res.roots.map((r) => {
        const effectiveNode = this.resolveRootNode(r.nodeId, targetNode)
        return mapRoot({ ...r, nodeId: effectiveNode === "local" ? "" : effectiveNode }, effectiveNode)
      })
      const current = this.rootsByConv.get(conversationId) ?? EMPTY_ROOTS
      const otherNodes = current.filter((r) => this.normalizeNode(r.machine) !== targetNode)
      const nextRoots = [...otherNodes, ...mapped]
      const prevIds = new Set(current.map((r) => r.id))
      this.rootsByConv.set(conversationId, nextRoots.length > 0 ? nextRoots : EMPTY_ROOTS)

      for (const r of res.roots) {
        const effectiveNode = this.resolveRootNode(r.nodeId, targetNode)
        const frontendId = qualifyFrontendRootId(effectiveNode, r.id)
        this.rootMetaById.set(frontendId, { nodeId: effectiveNode, serverRootId: r.id })
        if (!prevIds.has(frontendId)) {
          this.cache.clearErrors(frontendId)
          void this.cache.fetchDir(frontendId, "", true)
          if (!r.scratchpad && !r.agentNative) {
            void this.cache.fetchGitChanges(frontendId, "uncommitted", true)
          }
          this.watcher.ensureWatch(frontendId, r.treeRevision)
        }
      }
      this.emit()
    } catch {
      // Ignored on mid-flight disconnect
    }
  }

  list = (rootId: string, dir: string): readonly FileEntry[] | undefined => this.cache.list(rootId, dir)

  search = async (rootId: string, query: string, limit = 30): Promise<readonly FileEntry[]> => {
    const { nodeId, serverRootId } = this.resolveRootTarget(rootId)
    const res = await this.deps.rpc().searchWorkspacePaths(
      create(SearchWorkspacePathsRequestSchema, { target: makeTarget(nodeId), rootId: serverRootId, query, limit }),
      { headers: nodeHeaders(nodeId) }
    )
    return res.entries.map((e) => ({
      name: e.name,
      path: e.path,
      kind: e.kind === WorkspaceEntryKind.FOLDER ? "folder" : "file",
    }))
  }

  read = (rootId: string, path: string, versionId?: string): FileContent | undefined =>
    this.cache.read(rootId, path, versionId)

  versions = (rootId: string, path: string): readonly FileVersion[] => this.cache.versions(rootId, path)

  fileDiff = (rootId: string, path: string, scope: GitChangeScope, options?: FileDiffOptions): FileDiff | undefined =>
    this.cache.fileDiff(rootId, path, scope, options)

  gitChanges = (rootId: string, scope: GitChangeScope): readonly FileChange[] => this.cache.gitChanges(rootId, scope)

  isBootstrapping = (): boolean => (this.deps.isLiveV3() ? this.bootstrappingRoots : false)

  isDirLoading = (rootId: string, dir: string): boolean => this.cache.isDirLoading(rootId, dir)

  directoryError = (rootId: string, dir: string) => this.cache.directoryError(rootId, dir)
  fileError = (rootId: string, path: string, versionId?: string) => this.cache.fileError(rootId, path, versionId)
  diffError = (rootId: string, path: string, scope: GitChangeScope) => this.cache.diffError(rootId, path, scope)
  versionsStatus = (rootId: string, path: string): WorkspaceLoadStatus => this.cache.versionsStatus(rootId, path)

  contentStatus = (rootId: string, path: string, versionId?: string): WorkspaceLoadStatus =>
    this.cache.contentStatus(rootId, path, versionId)

  diffStatus = (
    rootId: string,
    path: string,
    scope: GitChangeScope,
    options?: FileDiffOptions
  ): WorkspaceLoadStatus => this.cache.diffStatus(rootId, path, scope, options)

  isGitChangesLoading = (rootId: string, scope: GitChangeScope): boolean => this.cache.isGitChangesLoading(rootId, scope)

  createFile = (rootId: string, dir: string, name: string): void => this.mutations.createFile(rootId, dir, name)

  createFolder = (rootId: string, dir: string, name: string): void => this.mutations.createFolder(rootId, dir, name)

  rename = (rootId: string, path: string, newName: string): void => this.mutations.rename(rootId, path, newName)

  remove = (rootId: string, paths: readonly string[]): void => this.mutations.remove(rootId, paths)

  move = (rootId: string, paths: readonly string[], targetDir: string): void =>
    this.mutations.move(rootId, paths, targetDir)

  write = (rootId: string, path: string, text: string): Promise<void> => this.mutations.write(rootId, path, text)
}
