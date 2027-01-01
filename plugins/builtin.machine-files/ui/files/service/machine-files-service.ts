import { create } from "@bufbuild/protobuf"
import { readDirectory } from "./directory-read"
import {
  FsEntryKind,
  GetMachineMetaRequestSchema,
  ListDirectoryRequestSchema,
  MachineFileKind,
  MachineFilesService as MachineFilesRpcService,
  OpenPathRequestSchema,
  ReadFileRequestSchema,
  RevealPathRequestSchema,
  PlaceSection,
  type FsEntry as ProtoFsEntry,
  type FsPlace as ProtoFsPlace,
} from "@vantaloom/contracts"
import { toast } from "@vantaloom/ui/components/sonner"
import { type Context, Service } from "@vantaloom/workbench-kernel"

import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import {
  type FsEntry,
  type FsPlace,
  MACHINE_FILES_SERVICE,
  type MachineFileContent,
  type MachineFilesService,
  type MachineRef,
} from "../../modules/machine-files/api"
import { NS } from "../i18n"
import {
  MachineFsMutations,
  type MachineFilesRpcClient,
  makeTarget,
  nodeHeaders,
} from "./machine-fs-mutations"

const PENDING_DIR: readonly FsEntry[] = Object.freeze([])
const EMPTY_PLACES: readonly FsPlace[] = Object.freeze([])

interface NodeMetaCache {
  fileManager: string
  separator: "\\" | "/"
  home: string
  root: { path: string; label: string }
  places: readonly FsPlace[]
}

type DirectoryRead = { entries?: readonly FsEntry[]; error?: string }

function isWindowsMachine(machine: MachineRef): boolean {
  const os = (machine.os ?? "").toLowerCase()
  if (os) return os.startsWith("windows")
  if (typeof navigator !== "undefined") return /win/i.test(navigator.userAgent)
  return true
}

function mapProtoEntry(e: ProtoFsEntry): FsEntry {
  const kind: FsEntry["kind"] =
    e.kind === FsEntryKind.DRIVE ? "drive" : e.kind === FsEntryKind.FOLDER ? "folder" : "file"
  return {
    name: e.name,
    path: e.path,
    kind,
    modified: e.modifiedUnixMs > 0n ? Number(e.modifiedUnixMs) : undefined,
    size: kind === "file" ? Number(e.byteSize) : undefined,
    type: e.typeLabel,
  }
}

function mapProtoPlace(p: ProtoFsPlace): FsPlace {
  const section: FsPlace["section"] =
    p.section === PlaceSection.TOP
      ? "top"
      : p.section === PlaceSection.DRIVES
        ? "drives"
        : "quick"
  return {
    id: p.id,
    label: p.label,
    path: p.path,
    icon: (p.icon || "folder") as FsPlace["icon"],
    pinned: p.pinned || undefined,
    section,
  }
}

/**
 * Live `MachineFilesService` (`core.machine-files`).
 * Routes both local and remote LoomNet machines via `X-Vantaloom-Node-Id`,
 * never permanently caches `PENDING_DIR` on `listDirectory` errors, and rolls back
 * failed optimistic `mkdir` / `rename` operations with explicit `toast.error`.
 */
export class MachineFilesServiceImpl extends Service implements MachineFilesService {
  static provide = MACHINE_FILES_SERVICE

  private readonly listeners = new Set<() => void>()
  private readonly metaByNode = new Map<string, NodeMetaCache>()
  private readonly inflightMeta = new Map<string, Promise<void>>()
  private readonly failedMetaNodes = new Set<string>()
  private readonly dirCache = new Map<string, readonly FsEntry[]>()
  private readonly missingDirs = new Set<string>()
  private readonly dirErrors = new Map<string, string>()
  private readonly inflightDirs = new Map<string, Promise<DirectoryRead>>()
  private readonly mutations: MachineFsMutations
  private syncedKey: string | null = null

  constructor(ctx: Context) {
    super(ctx, MACHINE_FILES_SERVICE)

    this.mutations = new MachineFsMutations({
      isConnected: () => this.isLiveV3(),
      rpc: () => this.rpc(),
      separator: (machine) => this.separator(machine),
      cacheKey: (nodeId, dirPath, machine) => this.cacheKey(nodeId, dirPath, machine),
      dirCache: this.dirCache,
      fetchDirectory: async (nodeId, dirPath, options) => {
        await this.fetchDirectory(nodeId, dirPath, options)
      },
      toastError: (msg) => {
        toast.error(msg)
      },
      emit: () => this.emit(),
    })

    const syncConnection = () => {
      const conn = this.ctx.backend.getConnectionSnapshot()
      if (!conn.connected || conn.wireMode !== "connect-v1") {
        if (this.syncedKey !== null) {
          this.syncedKey = null
          this.emit()
        }
        return
      }
      const key = `${conn.bootId ?? "v3"}:${conn.lastConnectedAtMs ?? 0}`
      if (this.syncedKey === key) return
      this.syncedKey = key
      this.metaByNode.clear()
      this.failedMetaNodes.clear()
      this.dirCache.clear()
      this.missingDirs.clear()
      this.dirErrors.clear()
      void this.bootstrapNodeMeta("local")
    }

    const unsubConn = this.ctx.backend.subscribeConnection(syncConnection)
    syncConnection()

    this.ctx.effect(
      () => () => {
        unsubConn()
      },
      "machineFiles.live"
    )
  }

  private isLiveV3(): boolean {
    const conn = this.ctx.backend.getConnectionSnapshot()
    return conn.connected && conn.wireMode === "connect-v1"
  }

  private rpc(): MachineFilesRpcClient {
    return this.ctx.backend.transport.client(MachineFilesRpcService)
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn()
  }

  private inferSeparator(nodeId: string, machine?: MachineRef): "\\" | "/" {
    const meta = this.metaByNode.get(nodeId)
    if (meta) return meta.separator
    if (machine) return isWindowsMachine(machine) ? "\\" : "/"
    return "\\"
  }

  private cacheKey(nodeId: string, dirPath: string, machine?: MachineRef): string {
    const cleanNode = nodeId || "local"
    const sep = this.inferSeparator(cleanNode, machine)
    let norm = dirPath
    if (sep === "\\" && norm.length > 3 && norm.endsWith("\\")) {
      norm = norm.slice(0, -1)
    } else if (sep === "\\" && /^[A-Za-z]:$/.test(norm)) {
      norm = `${norm}\\`
    }
    return `${cleanNode}::${norm}`
  }

  private ensureNodeMeta(nodeId: string): NodeMetaCache | undefined {
    const cleanNode = nodeId || "local"
    const cached = this.metaByNode.get(cleanNode)
    if (cached) return cached
    if (this.isLiveV3() && !this.inflightMeta.has(cleanNode) && !this.failedMetaNodes.has(cleanNode)) {
      void this.bootstrapNodeMeta(cleanNode)
    }
    return undefined
  }

  private bootstrapNodeMeta(nodeId: string): Promise<void> {
    const cleanNode = nodeId || "local"
    const existing = this.inflightMeta.get(cleanNode)
    if (existing) return existing

    const p = (async () => {
      try {
        const res = await this.rpc().getMachineMeta(
          create(GetMachineMetaRequestSchema, {
            target: makeTarget(cleanNode),
          }),
          { headers: nodeHeaders(cleanNode) }
        )
        this.failedMetaNodes.delete(cleanNode)
        const meta: NodeMetaCache = {
          fileManager: res.fileManager,
          separator: res.separator === "/" ? "/" : "\\",
          home: res.homePath,
          root: { path: res.rootPath, label: res.rootLabel },
          places: res.places.map(mapProtoPlace),
        }
        this.metaByNode.set(cleanNode, meta)
        this.emit()

        void this.fetchDirectory(cleanNode, meta.root.path, { silent: true })
        if (meta.home) void this.fetchDirectory(cleanNode, meta.home, { silent: true })
        for (const place of meta.places) {
          if (place.section === "quick") {
            void this.fetchDirectory(cleanNode, place.path, { silent: true })
          }
        }
      } catch {
        this.failedMetaNodes.add(cleanNode)
        this.emit()
      }
    })().finally(() => {
      if (this.inflightMeta.get(cleanNode) === p) {
        this.inflightMeta.delete(cleanNode)
      }
    })

    this.inflightMeta.set(cleanNode, p)
    return p
  }

  private fetchDirectory(
    nodeId: string,
    dirPath: string,
    options: { force?: boolean; silent?: boolean; machine?: MachineRef } = {}
  ): Promise<DirectoryRead> {
    const cleanNode = nodeId || "local"
    const key = this.cacheKey(cleanNode, dirPath, options.machine)
    if (!options.force) {
      const active = this.inflightDirs.get(key)
      if (active) return active
    }

    const p = (async () => {
      try {
        const res = await readDirectory(this.rpc().listDirectory(
          create(ListDirectoryRequestSchema, {
            target: makeTarget(cleanNode),
            path: dirPath,
          }),
          { headers: nodeHeaders(cleanNode) }
        ))
        this.dirErrors.delete(key)
        const entries = res?.entries.map(mapProtoEntry)
        if (entries === undefined) {
          this.dirCache.delete(key)
          this.missingDirs.add(key)
        } else {
          this.missingDirs.delete(key)
          this.dirCache.set(key, entries)
        }
        this.emit()
        return { entries }
      } catch (err) {
        // Never cache PENDING_DIR on failure; surface explicit error so retries work
        const msg = err instanceof Error ? err.message : String(err)
        if (!options.silent) {
          this.dirErrors.set(key, msg)
          toast.error(t(NS, "error.listDir", { path: dirPath || "/", message: msg }))
        }
        this.emit()
        return { error: msg }
      }
    })().finally(() => {
      if (this.inflightDirs.get(key) === p) {
        this.inflightDirs.delete(key)
        this.emit()
      }
    })

    this.inflightDirs.set(key, p)
    return p
  }

  refresh = (machine: MachineRef, path?: string): void => {
    if (!this.isLiveV3()) return
    const nodeId = machine.id || "local"
    this.failedMetaNodes.delete(nodeId)
    if (!this.metaByNode.has(nodeId)) {
      void this.bootstrapNodeMeta(nodeId)
    }

    if (path !== undefined) {
      const key = this.cacheKey(nodeId, path, machine)
      this.missingDirs.delete(key)
      this.dirErrors.delete(key)
      void this.fetchDirectory(nodeId, path, { force: true, machine })
      const sep = this.separator(machine)
      const lastSep = path.lastIndexOf(sep)
      if (lastSep >= 0) {
        const rawParent = path.slice(0, lastSep)
        const parentDir =
          sep === "\\" && /^[A-Za-z]:$/.test(rawParent) ? `${rawParent}\\` : rawParent || (sep === "/" ? "/" : "")
        if (parentDir !== path) {
          const parentKey = this.cacheKey(nodeId, parentDir, machine)
          this.missingDirs.delete(parentKey)
          this.dirErrors.delete(parentKey)
          void this.fetchDirectory(nodeId, parentDir, { force: true, silent: true, machine })
        }
      }
      return
    }

    const prefix = `${nodeId}::`
    for (const k of [...this.missingDirs]) {
      if (k.startsWith(prefix)) this.missingDirs.delete(k)
    }
    for (const k of [...this.dirErrors.keys()]) {
      if (k.startsWith(prefix)) this.dirErrors.delete(k)
    }
    const pathsToRefresh: string[] = []
    for (const key of this.dirCache.keys()) {
      if (key.startsWith(prefix)) {
        pathsToRefresh.push(key.slice(prefix.length))
      }
    }
    void this.bootstrapNodeMeta(nodeId)
    for (const p of pathsToRefresh) {
      void this.fetchDirectory(nodeId, p, { force: true, silent: true, machine })
    }
  }

  separator = (machine: MachineRef): "\\" | "/" => {
    const meta = this.ensureNodeMeta(machine.id || "local")
    if (meta) return meta.separator
    return isWindowsMachine(machine) ? "\\" : "/"
  }

  home = (machine: MachineRef): string => {
    const meta = this.ensureNodeMeta(machine.id || "local")
    if (meta) return meta.home
    return isWindowsMachine(machine) ? "" : "/"
  }

  root = (machine: MachineRef): { path: string; label: string } => {
    const meta = this.ensureNodeMeta(machine.id || "local")
    if (meta) return meta.root
    return isWindowsMachine(machine) ? { path: "", label: t(NS, "place.thisPc") } : { path: "/", label: "/" }
  }

  places = (machine: MachineRef): readonly FsPlace[] => {
    const meta = this.ensureNodeMeta(machine.id || "local")
    return meta ? meta.places : EMPTY_PLACES
  }

  readFile = async (machine: MachineRef, path: string): Promise<MachineFileContent> => {
    const nodeId = machine.id || "local"
    const res = await this.rpc().readFile(create(ReadFileRequestSchema, { target: makeTarget(nodeId), path }), {
      headers: nodeHeaders(nodeId),
    })
    const kind = res.kind === MachineFileKind.IMAGE ? "image" : res.kind === MachineFileKind.TEXT ? "text" : "binary"
    return {
      exists: res.exists,
      kind,
      text: res.text || undefined,
      url: res.dataUrl || undefined,
      size: Number(res.byteSize),
      mime: res.mime || undefined,
      tooLarge: res.tooLarge,
    }
  }

  fileManager = (machine: MachineRef): string => this.ensureNodeMeta(machine.id)?.fileManager ?? ""

  revealPath = async (machine: MachineRef, paths: string[]): Promise<void> => {
    const nodeId = machine.id
    await this.rpc().revealPath(create(RevealPathRequestSchema, { target: makeTarget(nodeId), paths }), {
      headers: nodeHeaders(nodeId),
    })
  }

  openWithSystem = async (machine: MachineRef, path: string): Promise<void> => {
    const nodeId = machine.id || "local"
    await this.rpc().openPath(create(OpenPathRequestSchema, { target: makeTarget(nodeId), path }), {
      headers: nodeHeaders(nodeId),
    })
  }

  list = (machine: MachineRef, path: string): readonly FsEntry[] | undefined => {
    const nodeId = machine.id || "local"
    const key = this.cacheKey(nodeId, path, machine)
    if (this.missingDirs.has(key)) {
      return undefined
    }
    const cached = this.dirCache.get(key)
    if (cached !== undefined) {
      return cached
    }
    if (!this.isLiveV3()) {
      return PENDING_DIR
    }
    this.ensureNodeMeta(nodeId)
    if (!this.inflightDirs.has(key) && !this.dirErrors.has(key)) {
      void this.fetchDirectory(nodeId, path, { machine })
    }
    return PENDING_DIR
  }

  loadDirectory = async (machine: MachineRef, path: string): Promise<readonly FsEntry[] | undefined> => {
    if (!this.isLiveV3()) throw new Error(t(NS, "error.disconnected"))
    const nodeId = machine.id || "local"
    const cached = this.dirCache.get(this.cacheKey(nodeId, path, machine))
    if (cached !== undefined) return cached
    const result = await this.fetchDirectory(nodeId, path, { machine, silent: true })
    if (result.error !== undefined) throw new Error(result.error)
    return result.entries
  }

  isDirLoading = (machine: MachineRef, path: string): boolean => {
    if (!this.isLiveV3()) return false
    const nodeId = machine.id || "local"
    const key = this.cacheKey(nodeId, path, machine)
    if (this.missingDirs.has(key)) return false
    return this.inflightDirs.has(key) && !this.dirCache.has(key)
  }

  dirError = (machine: MachineRef, path: string): string | undefined => {
    if (!this.isLiveV3()) return t(NS, "error.disconnected")
    const nodeId = machine.id || "local"
    const key = this.cacheKey(nodeId, path, machine)
    return this.dirErrors.get(key)
  }

  mkdir = (machine: MachineRef, dir: string, name: string): FsEntry => this.mutations.mkdir(machine, dir, name)

  rename = (machine: MachineRef, path: string, name: string): FsEntry | null =>
    this.mutations.rename(machine, path, name)
}
