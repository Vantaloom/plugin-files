import { create } from "@bufbuild/protobuf"
import type { WorkbenchTransport } from "@vantaloom/workbench-kernel"
import {
  CommandMetaSchema,
  CreateDirectoryRequestSchema,
  MachineFilesService as MachineFilesRpcService,
  NodeTargetSchema,
  QosTier,
  RenameEntryRequestSchema,
} from "@vantaloom/contracts"

import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import type { FsEntry, MachineRef } from "../../modules/machine-files/api"
import { NS } from "../i18n"
import { joinPath } from "../path-helpers"

export function createMachineFilesRpcClient(transport: WorkbenchTransport) {
  return transport.client(MachineFilesRpcService)
}
export type MachineFilesRpcClient = ReturnType<typeof createMachineFilesRpcClient>

export function nodeHeaders(nodeId: string): Record<string, string> | undefined {
  if (!nodeId || nodeId === "local") return undefined
  return { "X-Vantaloom-Node-Id": nodeId }
}

export function makeTarget(nodeId: string) {
  return create(NodeTargetSchema, { nodeId: nodeId || "local" })
}

export function makeCmdMeta(nodeId: string) {
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `mf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  return create(CommandMetaSchema, {
    commandId: id,
    qos: QosTier.P1_CONTROL,
    targetNodeId: nodeId || "local",
    clientSentAtUnixMs: BigInt(Date.now()),
  })
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export interface MachineFsMutationsDeps {
  isConnected: () => boolean
  rpc: () => MachineFilesRpcClient
  separator: (machine: MachineRef) => "\\" | "/"
  cacheKey: (nodeId: string, dirPath: string, machine?: MachineRef) => string
  dirCache: Map<string, readonly FsEntry[]>
  fetchDirectory: (
    nodeId: string,
    dirPath: string,
    options?: { force?: boolean; silent?: boolean; machine?: MachineRef }
  ) => Promise<void>
  toastError: (message: string) => void
  emit: () => void
}

export class MachineFsMutations {
  private readonly deps: MachineFsMutationsDeps

  constructor(deps: MachineFsMutationsDeps) {
    this.deps = deps
  }

  mkdir(machine: MachineRef, dir: string, name: string): FsEntry {
    const nodeId = machine.id || "local"
    const sep = this.deps.separator(machine)
    const trimmedBase = name.trim() || t(NS, "mkdir.defaultName")
    const folderTypeLabel = t(NS, "kind.folder")

    if (!this.deps.isConnected()) {
      this.deps.toastError(t(NS, "error.disconnected"))
      return {
        name: trimmedBase,
        path: joinPath(sep, dir, trimmedBase),
        kind: "folder",
        type: folderTypeLabel,
      }
    }

    const key = this.deps.cacheKey(nodeId, dir, machine)
    const prevExisting = this.deps.dirCache.get(key)
    const existing = prevExisting ?? []
    const taken = new Set(existing.map((e) => e.name.toLowerCase()))
    let unique = trimmedBase
    for (let n = 2; taken.has(unique.toLowerCase()); n += 1) {
      unique = `${trimmedBase} (${n})`
    }

    const optimistic: FsEntry = {
      name: unique,
      path: joinPath(sep, dir, unique),
      kind: "folder",
      modified: Date.now(),
      type: folderTypeLabel,
    }
    const childKey = this.deps.cacheKey(nodeId, optimistic.path, machine)

    this.deps.dirCache.set(key, [...existing, optimistic])
    this.deps.dirCache.set(childKey, [])
    this.deps.emit()

    void this.deps
      .rpc()
      .createDirectory(
        create(CreateDirectoryRequestSchema, {
          meta: makeCmdMeta(nodeId),
          dirPath: dir,
          name: unique,
        }),
        { headers: nodeHeaders(nodeId) }
      )
      .then(() => this.deps.fetchDirectory(nodeId, dir, { force: true, silent: true, machine }))
      .catch((err) => {
        if (prevExisting !== undefined) {
          this.deps.dirCache.set(key, prevExisting)
        } else {
          this.deps.dirCache.delete(key)
        }
        this.deps.dirCache.delete(childKey)
        this.deps.emit()
        this.deps.toastError(t(NS, "error.mkdir", { message: errorMessage(err) }))
        void this.deps.fetchDirectory(nodeId, dir, { force: true, silent: true, machine })
      })

    return optimistic
  }

  rename(machine: MachineRef, path: string, name: string): FsEntry | null {
    const trimmed = name.trim()
    if (!trimmed) return null
    if (!this.deps.isConnected()) {
      this.deps.toastError(t(NS, "error.disconnected"))
      return null
    }

    const nodeId = machine.id || "local"
    const sep = this.deps.separator(machine)
    const lastSep = path.lastIndexOf(sep)
    const rawParent = lastSep >= 0 ? path.slice(0, lastSep) : ""
    const parentDir =
      sep === "\\" && /^[A-Za-z]:$/.test(rawParent) ? `${rawParent}\\` : rawParent || (sep === "/" ? "/" : "")
    const parentKey = this.deps.cacheKey(nodeId, parentDir, machine)
    const prevSiblings = this.deps.dirCache.get(parentKey)
    const siblings = prevSiblings ?? []
    const current = siblings.find((e) => e.path === path)
    if (siblings.some((e) => e.path !== path && e.name.toLowerCase() === trimmed.toLowerCase())) {
      return null
    }

    const nextPath = joinPath(sep, parentDir, trimmed)
    const updated: FsEntry = {
      name: trimmed,
      path: nextPath,
      kind: current?.kind ?? "folder",
      modified: Date.now(),
      size: current?.size,
      type: current?.type ?? t(NS, "kind.folder"),
    }

    this.deps.dirCache.set(
      parentKey,
      siblings.map((e) => (e.path === path ? updated : e))
    )
    this.deps.emit()

    void this.deps
      .rpc()
      .renameEntry(
        create(RenameEntryRequestSchema, {
          meta: makeCmdMeta(nodeId),
          path,
          newName: trimmed,
        }),
        { headers: nodeHeaders(nodeId) }
      )
      .then((res) => {
        if (res.conflict) {
          if (prevSiblings !== undefined) this.deps.dirCache.set(parentKey, prevSiblings)
          else this.deps.dirCache.delete(parentKey)
          this.deps.emit()
          this.deps.toastError(t(NS, "error.renameConflict", { name: trimmed }))
        }
        return this.deps.fetchDirectory(nodeId, parentDir, { force: true, silent: true, machine })
      })
      .catch((err) => {
        if (prevSiblings !== undefined) this.deps.dirCache.set(parentKey, prevSiblings)
        else this.deps.dirCache.delete(parentKey)
        this.deps.emit()
        this.deps.toastError(t(NS, "error.rename", { message: errorMessage(err) }))
        void this.deps.fetchDirectory(nodeId, parentDir, { force: true, silent: true, machine })
      })

    return updated
  }
}
