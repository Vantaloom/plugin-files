import { create } from "@bufbuild/protobuf"
import {
  GetWorkspaceFileDiffRequestSchema,
  ListWorkspaceDirectoryRequestSchema,
  ListWorkspaceGitChangesRequestSchema,
  ListWorkspaceVersionsRequestSchema,
  ReadWorkspaceFileRequestSchema,
  WorkspaceContentKind,
} from "@vantaloom/contracts"

import type {
  FileChange,
  FileContent,
  FileDiff,
  FileDiffOptions,
  FileEntry,
  FileVersion,
  GitChangeScope,
  WorkspaceLoadStatus,
} from "../../modules/workspace-files/api"
import { ErrorCooldownTracker } from "./error-cooldown-tracker"
import {
  DEFAULT_ERROR_RETRY_TTL_MS,
  makeTarget,
  mapChange,
  mapEntry,
  mapVersion,
  NO_CHANGES,
  NO_VERSIONS,
  nodeHeaders,
  normDirRel,
  normFileRel,
  OPTIMISTIC_VERSIONS,
  PENDING_DIR,
  splitQualifiedRootId,
  toProtoScope,
  WORKING_VERSION,
  type WorkspaceRpcClient,
} from "./root-wire"

export * from "./root-wire"

export interface FileReadCacheDeps {
  isConnected: () => boolean
  rpc: () => WorkspaceRpcClient
  nodeForRoot: (rootId: string) => string
  serverRootIdForRoot?: (rootId: string) => string
  onTreeRevision?: (rootId: string, revision: bigint) => void
  emit: () => void
  errorRetryTtlMs?: number
  now?: () => number
}

export class WorkspaceFileReadCache {
  readonly dirCache = new Map<string, readonly FileEntry[]>()
  readonly missingDirs = new Set<string>()
  readonly dirErrors = new Map<string, string>()
  readonly watchedDirsByRoot = new Map<string, Set<string>>()
  readonly inflightDirs = new Map<string, Promise<void>>()

  readonly contentCache = new Map<string, FileContent | undefined>()
  readonly contentErrors = new Map<string, string>()
  readonly inflightContents = new Map<string, Promise<void>>()
  private readonly staleContents = new Set<string>()
  private generation = 0

  readonly versionsCache = new Map<string, readonly FileVersion[]>()
  readonly versionsErrors = new Map<string, string>()
  readonly inflightVersions = new Map<string, Promise<void>>()

  readonly changesCache = new Map<string, readonly FileChange[]>()
  readonly changesErrors = new Map<string, string>()
  readonly inflightChanges = new Map<string, Promise<void>>()

  readonly diffCache = new Map<string, FileDiff | undefined>()
  readonly diffErrors = new Map<string, string>()
  readonly inflightDiffs = new Map<string, Promise<void>>()

  readonly gitDirtyEpochs = new Map<string, number>()

  private readonly cooldown: ErrorCooldownTracker
  private readonly deps: FileReadCacheDeps

  constructor(deps: FileReadCacheDeps) {
    this.deps = deps
    this.cooldown = new ErrorCooldownTracker(
      deps.errorRetryTtlMs ?? DEFAULT_ERROR_RETRY_TTL_MS,
      deps.now ?? (() => Date.now())
    )
  }

  private wireRootId(rootId: string): string {
    return this.deps.serverRootIdForRoot
      ? this.deps.serverRootIdForRoot(rootId)
      : splitQualifiedRootId(rootId).serverRootId
  }

  private runFetch(
    key: string,
    force: boolean,
    inflight: Map<string, Promise<void>>,
    errors: Map<string, string>,
    domain: string,
    execute: () => Promise<void>,
    onError?: () => void
  ): Promise<void> {
    if (force) {
      this.cooldown.delete(errors, domain, key)
    } else {
      const active = inflight.get(key)
      if (active) return active
    }
    const generation = this.generation
    const p = (async () => {
      try {
        await execute()
        if (generation !== this.generation) return
        this.cooldown.delete(errors, domain, key)
        this.deps.emit()
      } catch (err) {
        if (generation !== this.generation) return
        onError?.()
        this.cooldown.set(errors, domain, key, err)
        this.deps.emit()
      }
    })().finally(() => {
      if (inflight.get(key) === p) inflight.delete(key)
      this.deps.emit()
    })
    inflight.set(key, p)
    return p
  }

  clearErrors(rootId?: string): void {
    if (!rootId) {
      this.cooldown.clearAll([
        this.dirErrors,
        this.contentErrors,
        this.versionsErrors,
        this.changesErrors,
        this.diffErrors,
      ])
      return
    }
    this.cooldown.clearPrefix(`${rootId}::`, [
      [this.dirErrors, "dir"],
      [this.contentErrors, "content"],
      [this.versionsErrors, "versions"],
      [this.changesErrors, "changes"],
      [this.diffErrors, "diff"],
    ])
  }

  dirKey(rootId: string, dir: string): string {
    return `${rootId}::${dir}`
  }

  contentKey(rootId: string, verId: string, path: string): string {
    return `${rootId}::${verId}::${path}`
  }

  reset(): void {
    this.generation++
    this.staleContents.clear()
    this.inflightContents.clear()
    this.dirCache.clear()
    this.missingDirs.clear()
    this.watchedDirsByRoot.clear()
    this.contentCache.clear()
    this.versionsCache.clear()
    this.changesCache.clear()
    this.diffCache.clear()
    this.gitDirtyEpochs.clear()
    this.clearErrors()
  }

  bumpGitDirty(rootId: string): void {
    this.gitDirtyEpochs.set(rootId, (this.gitDirtyEpochs.get(rootId) ?? 0) + 1)
  }

  clearGitArtifactsForRoot(rootId: string): void {
    const prefix = `${rootId}::`
    for (const k of [...this.diffCache.keys()]) {
      if (k.startsWith(prefix)) this.diffCache.delete(k)
    }
    for (const k of [...this.changesCache.keys()]) {
      if (k.startsWith(prefix)) this.changesCache.delete(k)
    }
    this.cooldown.clearPrefix(prefix, [
      [this.diffErrors, "diff"],
      [this.changesErrors, "changes"],
    ])
  }

  invalidateGitForRoot(rootId: string): void {
    this.bumpGitDirty(rootId)

    const rootPrefix = `${rootId}::`
    const activeVersionPaths: string[] = []
    for (const k of new Set([...this.versionsCache.keys(), ...this.versionsErrors.keys()])) {
      if (k.startsWith(rootPrefix)) {
        this.cooldown.delete(this.versionsErrors, "versions", k)
        activeVersionPaths.push(k.slice(rootPrefix.length))
      }
    }
    for (const p of activeVersionPaths) void this.fetchVersions(rootId, p, true)

    for (const k of [...this.diffCache.keys()]) {
      if (k.startsWith(rootPrefix)) this.diffCache.delete(k)
    }
    this.cooldown.clearPrefix(rootPrefix, [[this.diffErrors, "diff"]])

    for (const scope of ["uncommitted", "branch"] as const) {
      const ck = `${rootId}::${scope}`
      if (this.changesCache.has(ck) || this.changesErrors.has(ck)) {
        this.cooldown.delete(this.changesErrors, "changes", ck)
        void this.fetchGitChanges(rootId, scope, true)
      }
    }
    this.deps.emit()
  }

  handleDeltaEvent(rootId: string, fullRescan: boolean, changedDirs: readonly string[], gitDirty: boolean): void {
    const activeDirs = this.watchedDirsByRoot.get(rootId)
    // 监看会把子目录合并到祖先。只标记可能变化的工作版本，打开的标签后台核对，保留旧正文。
    if (fullRescan || changedDirs.length) {
      const prefix = `${rootId}::${WORKING_VERSION}::`
      const dirs = changedDirs.map(normDirRel)
      const keys = new Set([...this.contentCache.keys(), ...this.inflightContents.keys(), ...this.contentErrors.keys()])
      for (const key of keys) {
        if (!key.startsWith(prefix)) continue
        const path = key.slice(prefix.length)
        if (!fullRescan && !dirs.some((dir) => !dir || dir === "." || path.startsWith(dir + "/"))) continue
        this.cooldown.delete(this.contentErrors, "content", key)
        this.staleContents.add(key)
      }
    }
    if (fullRescan) {
      this.cooldown.clearPrefix(`${rootId}::`, [[this.dirErrors, "dir"]])
      if (activeDirs && activeDirs.size > 0) {
        for (const d of activeDirs) void this.fetchDir(rootId, d, true)
      } else {
        void this.fetchDir(rootId, "", true)
      }
    } else {
      for (const d of changedDirs) {
        const normD = normDirRel(d)
        this.cooldown.delete(this.dirErrors, "dir", this.dirKey(rootId, normD))
        if (!activeDirs || activeDirs.has(normD)) void this.fetchDir(rootId, normD, true)
      }
    }
    if (gitDirty) this.invalidateGitForRoot(rootId)
    else if (fullRescan || changedDirs.length) this.deps.emit()
  }

  fetchDir(rootId: string, dir: string, force = false): Promise<void> {
    const key = this.dirKey(rootId, dir)
    let rootSet = this.watchedDirsByRoot.get(rootId)
    if (!rootSet) {
      rootSet = new Set()
      this.watchedDirsByRoot.set(rootId, rootSet)
    }
    rootSet.add(dir)

    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    return this.runFetch(
      key,
      force,
      this.inflightDirs,
      this.dirErrors,
      "dir",
      async () => {
        const res = await this.deps.rpc().listWorkspaceDirectory(
          create(ListWorkspaceDirectoryRequestSchema, { target: makeTarget(nodeId), rootId: serverRootId, dir }),
          { headers: nodeHeaders(nodeId) }
        )
        if (res.treeRevision > 0n) this.deps.onTreeRevision?.(rootId, res.treeRevision)
        if (!res.exists) {
          this.dirCache.delete(key)
          this.missingDirs.add(key)
        } else {
          this.missingDirs.delete(key)
          this.dirCache.set(key, res.entries.map(mapEntry))
        }
      },
      () => {
        this.dirCache.delete(key)
        this.missingDirs.delete(key)
      }
    )
  }

  fetchContent(rootId: string, path: string, verId: string, force = false): Promise<void> {
    const key = this.contentKey(rootId, verId, path)
    const active = this.inflightContents.get(key)
    if (active && !force) return active
    this.staleContents.delete(key)
    const generation = this.generation
    const previous = this.contentCache.get(key)
    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    return this.runFetch(key, force, this.inflightContents, this.contentErrors, "content", async () => {
      const res = await this.deps.rpc().readWorkspaceFile(
        create(ReadWorkspaceFileRequestSchema, {
          target: makeTarget(nodeId),
          rootId: serverRootId,
          path,
          versionId: verId,
        }),
        { headers: nodeHeaders(nodeId) }
      )
      if (generation !== this.generation || this.contentCache.get(key) !== previous) return
      if (!res.exists) {
        this.contentCache.set(key, undefined)
        return
      }
      const kind: FileContent["kind"] =
        res.kind === WorkspaceContentKind.IMAGE
          ? "image"
          : res.kind === WorkspaceContentKind.BINARY
            ? "binary"
            : "text"
      const next: FileContent = {
        path: res.path || path,
        versionId: res.versionId || verId,
        kind,
        text: kind === "text" || res.text ? res.text : undefined,
        url: kind === "image" || res.mime?.startsWith("video/") ? res.dataUrl || undefined : undefined,
        size: Number(res.byteSize),
        mime: res.mime || undefined,
      }
      if (previous && previous.path === next.path && previous.versionId === next.versionId &&
          previous.kind === next.kind && previous.mime === next.mime && previous.size === next.size &&
          previous.text === next.text && previous.url === next.url) return
      this.contentCache.set(key, next)
    }, () => {
      if (this.contentCache.get(key) === previous) this.contentCache.delete(key)
    })
  }

  fetchVersions(rootId: string, path: string, force = false): Promise<void> {
    const key = `${rootId}::${path}`
    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    return this.runFetch(key, force, this.inflightVersions, this.versionsErrors, "versions", async () => {
      const res = await this.deps.rpc().listWorkspaceVersions(
        create(ListWorkspaceVersionsRequestSchema, { target: makeTarget(nodeId), rootId: serverRootId, path }),
        { headers: nodeHeaders(nodeId) }
      )
      this.versionsCache.set(key, res.versions.length > 0 ? res.versions.map(mapVersion) : NO_VERSIONS)
    })
  }

  fetchGitChanges(rootId: string, scope: GitChangeScope, force = false): Promise<void> {
    const key = `${rootId}::${scope}`
    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    return this.runFetch(key, force, this.inflightChanges, this.changesErrors, "changes", async () => {
      const res = await this.deps.rpc().listWorkspaceGitChanges(
        create(ListWorkspaceGitChangesRequestSchema, {
          target: makeTarget(nodeId),
          rootId: serverRootId,
          scope: toProtoScope(scope),
        }),
        { headers: nodeHeaders(nodeId) }
      )
      this.changesCache.set(key, res.changes.map(mapChange))
    })
  }

  fetchDiff(rootId: string, path: string, scope: GitChangeScope, ignoreWS: boolean, force = false): Promise<void> {
    const key = `${rootId}::${scope}::${ignoreWS ? 1 : 0}::${path}`
    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    return this.runFetch(key, force, this.inflightDiffs, this.diffErrors, "diff", async () => {
      const res = await this.deps.rpc().getWorkspaceFileDiff(
        create(GetWorkspaceFileDiffRequestSchema, {
          target: makeTarget(nodeId),
          rootId: serverRootId,
          path,
          scope: toProtoScope(scope),
          ignoreWhitespace: ignoreWS,
        }),
        { headers: nodeHeaders(nodeId) }
      )
      this.diffCache.set(key, res.exists ? { binary: res.binary, diff: res.diff } : undefined)
    })
  }

  list(rootId: string, dir: string): readonly FileEntry[] | undefined {
    const normDir = normDirRel(dir)
    const key = this.dirKey(rootId, normDir)
    if (!this.deps.isConnected()) return this.dirCache.get(key)
    if (this.missingDirs.has(key)) return undefined
    const cached = this.dirCache.get(key)
    if (cached !== undefined) return cached
    if (this.cooldown.isCooling(this.dirErrors, "dir", key)) return undefined
    if (!this.inflightDirs.has(key)) void this.fetchDir(rootId, normDir)
    return PENDING_DIR
  }

  read(rootId: string, path: string, versionId?: string): FileContent | undefined {
    const normPath = normFileRel(path)
    const ver = versionId || WORKING_VERSION
    const key = this.contentKey(rootId, ver, normPath)
    if ((!this.contentCache.has(key) || this.staleContents.has(key)) &&
        this.deps.isConnected() && !this.cooldown.isCooling(this.contentErrors, "content", key)) {
      void this.fetchContent(rootId, normPath, ver)
    }
    return this.contentCache.get(key)
  }

  versions(rootId: string, path: string): readonly FileVersion[] {
    const normPath = normFileRel(path)
    const key = `${rootId}::${normPath}`
    const cached = this.versionsCache.get(key)
    if (cached !== undefined) return cached
    if (!this.deps.isConnected() || this.cooldown.isCooling(this.versionsErrors, "versions", key)) return NO_VERSIONS
    void this.fetchVersions(rootId, normPath)
    return OPTIMISTIC_VERSIONS
  }

  fileDiff(rootId: string, path: string, scope: GitChangeScope, options: FileDiffOptions = {}): FileDiff | undefined {
    const normPath = normFileRel(path)
    const ignoreWS = Boolean(options.ignoreWhitespace)
    const key = `${rootId}::${scope}::${ignoreWS ? 1 : 0}::${normPath}`
    if (this.diffCache.has(key)) return this.diffCache.get(key)
    if (!this.deps.isConnected() || this.cooldown.isCooling(this.diffErrors, "diff", key)) return undefined
    void this.fetchDiff(rootId, normPath, scope, ignoreWS)
    return undefined
  }

  gitChanges(rootId: string, scope: GitChangeScope): readonly FileChange[] {
    const key = `${rootId}::${scope}`
    const cached = this.changesCache.get(key)
    if (cached !== undefined) return cached
    if (!this.deps.isConnected() || this.cooldown.isCooling(this.changesErrors, "changes", key)) return NO_CHANGES
    void this.fetchGitChanges(rootId, scope)
    return NO_CHANGES
  }

  isDirLoading(rootId: string, dir: string): boolean {
    if (!this.deps.isConnected()) return false
    const key = this.dirKey(rootId, normDirRel(dir))
    if (this.missingDirs.has(key)) return false
    return this.inflightDirs.has(key) && !this.dirCache.has(key)
  }

  directoryError(rootId: string, dir: string) {
    return this.dirErrors.get(this.dirKey(rootId, normDirRel(dir)))
  }

  fileError(rootId: string, path: string, versionId?: string) {
    const rel = normFileRel(path)
    return this.contentErrors.get(this.contentKey(rootId, versionId || WORKING_VERSION, rel))
      ?? this.versionsErrors.get(`${rootId}::${rel}`)
  }

  diffError(rootId: string, path: string, scope: GitChangeScope) {
    return this.diffErrors.get(`${rootId}::${scope}::0::${normFileRel(path)}`)
  }

  versionsStatus(rootId: string, path: string): WorkspaceLoadStatus {
    const normPath = normFileRel(path)
    const key = `${rootId}::${normPath}`
    if (this.inflightVersions.has(key)) return "loading"
    if (!this.deps.isConnected()) return this.versionsCache.has(key) ? "ready" : "error"
    if (this.cooldown.isCooling(this.versionsErrors, "versions", key)) return "error"
    if (this.versionsCache.has(key)) return this.versionsCache.get(key)!.length > 0 ? "ready" : "missing"
    void this.fetchVersions(rootId, normPath)
    return "loading"
  }

  contentStatus(rootId: string, path: string, versionId?: string): WorkspaceLoadStatus {
    const normPath = normFileRel(path)
    const ver = versionId || WORKING_VERSION
    const key = this.contentKey(rootId, ver, normPath)
    if (this.inflightContents.has(key)) return "loading"
    if (!this.deps.isConnected()) return this.contentCache.get(key) !== undefined ? "ready" : "error"
    if (this.cooldown.isCooling(this.contentErrors, "content", key)) return "error"
    if (this.contentCache.has(key)) return this.contentCache.get(key) !== undefined ? "ready" : "missing"
    void this.fetchContent(rootId, normPath, ver)
    return "loading"
  }

  diffStatus(rootId: string, path: string, scope: GitChangeScope, options: FileDiffOptions = {}): WorkspaceLoadStatus {
    const normPath = normFileRel(path)
    const ignoreWS = Boolean(options.ignoreWhitespace)
    const key = `${rootId}::${scope}::${ignoreWS ? 1 : 0}::${normPath}`
    if (this.inflightDiffs.has(key)) return "loading"
    if (!this.deps.isConnected()) return this.diffCache.get(key) !== undefined ? "ready" : "error"
    if (this.cooldown.isCooling(this.diffErrors, "diff", key)) return "error"
    if (this.diffCache.has(key)) return this.diffCache.get(key) !== undefined ? "ready" : "missing"
    void this.fetchDiff(rootId, normPath, scope, ignoreWS)
    return "loading"
  }

  isGitChangesLoading(rootId: string, scope: GitChangeScope): boolean {
    if (!this.deps.isConnected()) return false
    const key = `${rootId}::${scope}`
    if (this.inflightChanges.has(key)) return !this.changesCache.has(key)
    if (!this.changesCache.has(key) && !this.cooldown.isCooling(this.changesErrors, "changes", key)) {
      void this.fetchGitChanges(rootId, scope)
      return true
    }
    return false
  }
}
