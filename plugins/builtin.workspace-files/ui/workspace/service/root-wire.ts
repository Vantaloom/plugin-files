import { create } from "@bufbuild/protobuf"
import {
  CommandMetaSchema,
  NodeTargetSchema,
  QosTier,
  WorkspaceChangeScope,
  WorkspaceChangeStatus,
  WorkspaceEntryKind,
  WorkspaceFilesService as WorkspaceFilesRpcService,
  WorkspaceVersionKind,
  type WorkspaceEntry,
  type WorkspaceFileChange,
  type WorkspaceFileVersion,
  type WorkspaceRootItem,
} from "@vantaloom/contracts"
import type { WorkbenchTransport } from "@vantaloom/workbench-kernel"

import { compareText } from "@vantaloom/plugin-sdk/shared/collate"

import type {
  FileChange,
  FileEntry,
  FileVersion,
  GitChangeScope,
  WorkspaceRoot,
} from "../../modules/workspace-files/api"

export const WORKING_VERSION = "working"
export const DEFAULT_ERROR_RETRY_TTL_MS = 3_000

export function createWorkspaceRpcClient(transport: WorkbenchTransport) {
  return transport.client(WorkspaceFilesRpcService)
}
export type WorkspaceRpcClient = ReturnType<typeof createWorkspaceRpcClient>

export const EMPTY_ROOTS: readonly WorkspaceRoot[] = Object.freeze([])
export const PENDING_DIR: readonly FileEntry[] = Object.freeze([])
export const NO_VERSIONS: readonly FileVersion[] = Object.freeze([])
export const OPTIMISTIC_VERSIONS: readonly FileVersion[] = Object.freeze([
  { id: WORKING_VERSION, kind: "working", at: Date.now(), message: "" },
])
export const NO_CHANGES: readonly FileChange[] = Object.freeze([])

export const joinRel = (dir: string, name: string) => (dir ? `${dir}/${name}` : name)
export const parentRel = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "")
export const baseRel = (p: string) => p.slice(p.lastIndexOf("/") + 1)
export const normDirRel = (dir: string) => dir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
export const normFileRel = (path: string) => path.replace(/\\/g, "/").replace(/^\/+/, "")

export const byName = (a: FileEntry, b: FileEntry) =>
  a.kind === b.kind ? compareText(a.name, b.name, "en", { sensitivity: "base" }) : a.kind === "folder" ? -1 : 1

export interface RootTargetMeta {
  readonly nodeId: string
  readonly serverRootId: string
}

/**
 * Qualifies remote workspace root IDs on the frontend (`<nodeId>:<serverRootId>`) while
 * keeping `"local"` root IDs 100% unchanged for zero single-machine regression.
 * Uses single `:` (matching `BrowserSessionsService.qualifyFrontendPageId`) so multi-root
 * trees in `companion-files` that join `${rootId}::${relPath}` and split via `indexOf("::")`
 * never collide with the root qualifier.
 */
export function qualifyFrontendRootId(cleanNodeId: string, rawServerRootId: string): string {
  const node = cleanNodeId?.trim() || "local"
  if (node === "local" || !rawServerRootId) return rawServerRootId
  const prefix = `${node}:`
  return rawServerRootId.startsWith(prefix) ? rawServerRootId : `${prefix}${rawServerRootId}`
}

export function splitQualifiedRootId(frontendRootId: string): { nodeId?: string; serverRootId: string } {
  const doubleSep = frontendRootId.indexOf("::")
  if (doubleSep > 0) {
    const nodeId = frontendRootId.slice(0, doubleSep).trim()
    const serverRootId = frontendRootId.slice(doubleSep + 2)
    if (nodeId && serverRootId) {
      return { nodeId, serverRootId }
    }
  }
  const sep = frontendRootId.indexOf(":")
  if (sep > 0) {
    const nodeId = frontendRootId.slice(0, sep).trim()
    const serverRootId = frontendRootId.slice(sep + 1)
    if (nodeId && serverRootId) {
      return { nodeId, serverRootId }
    }
  }
  return { serverRootId: frontendRootId }
}

export function nodeHeaders(nodeId: string): Record<string, string> | undefined {
  if (!nodeId || nodeId === "local") return undefined
  return { "X-Vantaloom-Node-Id": nodeId }
}

export function makeTarget(nodeId = "local") {
  return create(NodeTargetSchema, { nodeId: nodeId || "local" })
}

export function makeCmdMeta(nodeId = "local", qos: QosTier = QosTier.P1_CONTROL) {
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  return create(CommandMetaSchema, {
    commandId: id,
    qos,
    targetNodeId: nodeId || "local",
    clientSentAtUnixMs: BigInt(Date.now()),
  })
}

export function parseFolderUri(raw: string): { nodeId: string; path: string } | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const m = /^machine:\/\/([^/]+)\/(.+)$/i.exec(trimmed)
  if (m) {
    const nodeId = m[1]!.trim() || "local"
    const body = m[2]!
    if (/^[A-Za-z]:/.test(body) || /^\\\\/.test(body)) {
      return { nodeId, path: body }
    }
    return { nodeId, path: body.startsWith("/") ? body : `/${body}` }
  }
  if (/^[a-z]+:\/\//i.test(trimmed)) return null
  return { nodeId: "local", path: trimmed }
}

export function mapRoot(r: WorkspaceRootItem, fallbackNodeId = "local"): WorkspaceRoot {
  const effectiveNode = (r.nodeId || fallbackNodeId || "local").trim() || "local"
  return {
    id: qualifyFrontendRootId(effectiveNode, r.id),
    name: r.name,
    displayPath: r.displayPath,
    machine: effectiveNode !== "local" ? effectiveNode : undefined,
    ...(r.scratchpad ? { scratchpad: true } : {}),
    ...(r.agentNative ? { agentNative: true } : {}),
    ...(r.readOnly ? { readOnly: true } : {}),
  }
}

export function mapEntry(e: WorkspaceEntry): FileEntry {
  return {
    name: e.name,
    path: e.path,
    kind: e.kind === WorkspaceEntryKind.FOLDER ? "folder" : "file",
  }
}

export function mapChange(c: WorkspaceFileChange): FileChange {
  const status: FileChange["status"] =
    c.status === WorkspaceChangeStatus.ADDED
      ? "added"
      : c.status === WorkspaceChangeStatus.DELETED
        ? "deleted"
        : c.status === WorkspaceChangeStatus.RENAMED
          ? "renamed"
          : "modified"
  return {
    path: c.path,
    status,
    additions: c.additions,
    deletions: c.deletions,
    oldPath: c.oldPath || undefined,
  }
}

export function mapVersion(v: WorkspaceFileVersion): FileVersion {
  return {
    id: v.id,
    kind: v.kind === WorkspaceVersionKind.WORKING ? "working" : "commit",
    at: Number(v.atUnixMs),
    message: v.message,
    author: v.author || undefined,
    shortId: v.shortId || undefined,
  }
}

export function toProtoScope(scope: GitChangeScope): WorkspaceChangeScope {
  return scope === "branch" ? WorkspaceChangeScope.BRANCH : WorkspaceChangeScope.UNCOMMITTED
}
