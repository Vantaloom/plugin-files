import { create } from "@bufbuild/protobuf"
import {
  CreateWorkspaceEntryRequestSchema,
  MoveWorkspaceEntriesRequestSchema,
  RemoveWorkspaceEntriesRequestSchema,
  RenameWorkspaceEntryRequestSchema,
  WorkspaceEntryKind,
  WriteWorkspaceFileRequestSchema,
} from "@vantaloom/contracts"

import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import type { FileEntry } from "../../modules/workspace-files/api"
import { NS } from "../i18n"
import {
  baseRel,
  byName,
  joinRel,
  makeCmdMeta,
  nodeHeaders,
  normDirRel,
  normFileRel,
  parentRel,
  PENDING_DIR,
  splitQualifiedRootId,
  WORKING_VERSION,
  type WorkspaceFileReadCache,
  type WorkspaceRpcClient,
} from "./file-read-cache"

export interface WorkspaceMutationsDeps {
  isConnected: () => boolean
  rpc: () => WorkspaceRpcClient
  cache: WorkspaceFileReadCache
  nodeForRoot: (rootId: string) => string
  serverRootIdForRoot?: (rootId: string) => string
  recordAudit: (action: string) => void
  toastError: (message: string) => void
  emit: () => void
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class WorkspaceFileMutations {
  private readonly deps: WorkspaceMutationsDeps

  constructor(deps: WorkspaceMutationsDeps) {
    this.deps = deps
  }

  private wireRootId(rootId: string): string {
    return this.deps.serverRootIdForRoot
      ? this.deps.serverRootIdForRoot(rootId)
      : splitQualifiedRootId(rootId).serverRootId
  }

  createFile(rootId: string, dir: string, name: string): void {
    if (!this.deps.isConnected()) {
      this.deps.toastError(t(NS, "error.disconnected"))
      return
    }
    const normDir = normDirRel(dir)
    const nextPath = joinRel(normDir, name)
    const key = this.deps.cache.dirKey(rootId, normDir)
    const prevSiblings = this.deps.cache.dirCache.get(key)
    const siblings = prevSiblings ?? []
    if (!siblings.some((e) => e.name === name)) {
      this.deps.cache.dirCache.set(key, [...siblings, { name, path: nextPath, kind: "file" as const }].sort(byName))
      this.deps.emit()
    }
    this.deps.recordAudit(`新建文件 ${nextPath}`)

    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    void this.deps
      .rpc()
      .createWorkspaceEntry(
        create(CreateWorkspaceEntryRequestSchema, {
          meta: makeCmdMeta(nodeId),
          rootId: serverRootId,
          dir: normDir,
          name,
          kind: WorkspaceEntryKind.FILE,
        }),
        { headers: nodeHeaders(nodeId) }
      )
      .then(() => this.deps.cache.fetchDir(rootId, normDir, true))
      .catch((err) => {
        if (prevSiblings !== undefined) this.deps.cache.dirCache.set(key, prevSiblings)
        else this.deps.cache.dirCache.delete(key)
        this.deps.emit()
        this.deps.toastError(t(NS, "error.createFile", { message: errorMessage(err) }))
        void this.deps.cache.fetchDir(rootId, normDir, true)
      })
  }

  createFolder(rootId: string, dir: string, name: string): void {
    if (!this.deps.isConnected()) {
      this.deps.toastError(t(NS, "error.disconnected"))
      return
    }
    const normDir = normDirRel(dir)
    const nextPath = joinRel(normDir, name)
    const key = this.deps.cache.dirKey(rootId, normDir)
    const childKey = this.deps.cache.dirKey(rootId, nextPath)
    const prevSiblings = this.deps.cache.dirCache.get(key)
    const siblings = prevSiblings ?? []
    if (!siblings.some((e) => e.name === name)) {
      this.deps.cache.dirCache.set(key, [...siblings, { name, path: nextPath, kind: "folder" as const }].sort(byName))
      this.deps.cache.dirCache.set(childKey, PENDING_DIR)
      this.deps.emit()
    }
    this.deps.recordAudit(`新建文件夹 ${nextPath}`)

    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    void this.deps
      .rpc()
      .createWorkspaceEntry(
        create(CreateWorkspaceEntryRequestSchema, {
          meta: makeCmdMeta(nodeId),
          rootId: serverRootId,
          dir: normDir,
          name,
          kind: WorkspaceEntryKind.FOLDER,
        }),
        { headers: nodeHeaders(nodeId) }
      )
      .then(() => this.deps.cache.fetchDir(rootId, normDir, true))
      .catch((err) => {
        if (prevSiblings !== undefined) this.deps.cache.dirCache.set(key, prevSiblings)
        else this.deps.cache.dirCache.delete(key)
        if (this.deps.cache.dirCache.get(childKey) === PENDING_DIR) {
          this.deps.cache.dirCache.delete(childKey)
        }
        this.deps.emit()
        this.deps.toastError(t(NS, "error.createFolder", { message: errorMessage(err) }))
        void this.deps.cache.fetchDir(rootId, normDir, true)
      })
  }

  rename(rootId: string, path: string, newName: string): void {
    if (!this.deps.isConnected()) {
      this.deps.toastError(t(NS, "error.disconnected"))
      return
    }
    const normPath = normFileRel(path)
    const dir = parentRel(normPath)
    const nextPath = joinRel(dir, newName)
    const key = this.deps.cache.dirKey(rootId, dir)
    const prevSiblings = this.deps.cache.dirCache.get(key)
    if (prevSiblings) {
      this.deps.cache.dirCache.set(
        key,
        prevSiblings.map((e) => (e.path === normPath ? { ...e, name: newName, path: nextPath } : e)).sort(byName)
      )
      this.deps.emit()
    }
    this.deps.recordAudit(`改名 ${normPath} → ${newName}`)

    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    void this.deps
      .rpc()
      .renameWorkspaceEntry(
        create(RenameWorkspaceEntryRequestSchema, {
          meta: makeCmdMeta(nodeId),
          rootId: serverRootId,
          path: normPath,
          newName,
        }),
        { headers: nodeHeaders(nodeId) }
      )
      .then((res) => {
        if (res.conflict) {
          if (prevSiblings !== undefined) this.deps.cache.dirCache.set(key, prevSiblings)
          this.deps.emit()
          this.deps.toastError(t(NS, "error.renameConflict", { name: newName }))
        }
        return this.deps.cache.fetchDir(rootId, dir, true)
      })
      .catch((err) => {
        if (prevSiblings !== undefined) this.deps.cache.dirCache.set(key, prevSiblings)
        this.deps.emit()
        this.deps.toastError(t(NS, "error.rename", { message: errorMessage(err) }))
        void this.deps.cache.fetchDir(rootId, dir, true)
      })
  }

  remove(rootId: string, paths: readonly string[]): void {
    if (!this.deps.isConnected()) {
      this.deps.toastError(t(NS, "error.disconnected"))
      return
    }
    if (paths.length === 0) return
    const normPaths = paths.map(normFileRel)
    const delSet = new Set(normPaths)
    const parentDirs = new Set<string>()
    const snapshot = new Map<string, readonly FileEntry[]>()

    for (const p of normPaths) {
      const dir = parentRel(p)
      parentDirs.add(dir)
      const key = this.deps.cache.dirKey(rootId, dir)
      const siblings = this.deps.cache.dirCache.get(key)
      if (siblings) {
        if (!snapshot.has(key)) snapshot.set(key, siblings)
        this.deps.cache.dirCache.set(
          key,
          siblings.filter((e) => !delSet.has(e.path))
        )
      }
    }
    this.deps.emit()
    this.deps.recordAudit(`删除 ${normPaths.join("、")}`)

    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    void this.deps
      .rpc()
      .removeWorkspaceEntries(
        create(RemoveWorkspaceEntriesRequestSchema, {
          meta: makeCmdMeta(nodeId),
          rootId: serverRootId,
          paths: normPaths,
        }),
        { headers: nodeHeaders(nodeId) }
      )
      .then(() => {
        for (const dir of parentDirs) void this.deps.cache.fetchDir(rootId, dir, true)
      })
      .catch((err) => {
        for (const [key, prev] of snapshot) {
          this.deps.cache.dirCache.set(key, prev)
        }
        this.deps.emit()
        this.deps.toastError(t(NS, "error.remove", { message: errorMessage(err) }))
        for (const dir of parentDirs) void this.deps.cache.fetchDir(rootId, dir, true)
      })
  }

  move(rootId: string, paths: readonly string[], targetDir: string): void {
    if (!this.deps.isConnected()) {
      this.deps.toastError(t(NS, "error.disconnected"))
      return
    }
    if (paths.length === 0) return
    const normTarget = normDirRel(targetDir)
    const normPaths = paths.map(normFileRel)
    const sourceDirs = new Set(normPaths.map(parentRel))
    this.deps.recordAudit(`移动 ${normPaths.map(baseRel).join("、")} → ${normTarget || "根目录"}`)

    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    void this.deps
      .rpc()
      .moveWorkspaceEntries(
        create(MoveWorkspaceEntriesRequestSchema, {
          meta: makeCmdMeta(nodeId),
          rootId: serverRootId,
          paths: normPaths,
          targetDir: normTarget,
        }),
        { headers: nodeHeaders(nodeId) }
      )
      .then(() => {
        void this.deps.cache.fetchDir(rootId, normTarget, true)
        for (const dir of sourceDirs) void this.deps.cache.fetchDir(rootId, dir, true)
      })
      .catch((err) => {
        this.deps.toastError(t(NS, "error.move", { message: errorMessage(err) }))
        void this.deps.cache.fetchDir(rootId, normTarget, true)
        for (const dir of sourceDirs) void this.deps.cache.fetchDir(rootId, dir, true)
      })
  }

  async write(rootId: string, path: string, text: string): Promise<void> {
    if (!this.deps.isConnected()) {
      const msg = t(NS, "error.disconnected")
      this.deps.toastError(msg)
      throw new Error(msg)
    }
    const normPath = normFileRel(path)
    const bytes = new TextEncoder().encode(text)
    const workingKey = this.deps.cache.contentKey(rootId, WORKING_VERSION, normPath)
    const hadPrev = this.deps.cache.contentCache.has(workingKey)
    const prev = this.deps.cache.contentCache.get(workingKey)

    this.deps.cache.contentErrors.delete(workingKey)
    this.deps.cache.contentCache.set(workingKey, {
      path: normPath,
      versionId: WORKING_VERSION,
      kind: "text",
      text,
      size: bytes.byteLength,
      mime: prev?.mime ?? "text/plain;charset=utf-8",
    })
    this.deps.emit()
    this.deps.recordAudit(`保存文件 ${normPath}`)

    const nodeId = this.deps.nodeForRoot(rootId)
    const serverRootId = this.wireRootId(rootId)
    try {
      await this.deps.rpc().writeWorkspaceFile(
        create(WriteWorkspaceFileRequestSchema, {
          meta: makeCmdMeta(nodeId),
          rootId: serverRootId,
          path: normPath,
          text,
        }),
        { headers: nodeHeaders(nodeId) }
      )
    } catch (err) {
      if (hadPrev) {
        this.deps.cache.contentCache.set(workingKey, prev)
      } else {
        this.deps.cache.contentCache.delete(workingKey)
      }
      this.deps.emit()
      this.deps.toastError(t(NS, "error.write", { message: errorMessage(err) }))
      throw err
    }

    this.deps.cache.bumpGitDirty(rootId)
    this.deps.cache.clearGitArtifactsForRoot(rootId)
    this.deps.emit()
  }
}
