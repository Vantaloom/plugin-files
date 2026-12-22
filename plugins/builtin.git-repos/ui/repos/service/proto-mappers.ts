import { create } from "@bufbuild/protobuf"
import type { WorkbenchTransport } from "@vantaloom/workbench-kernel"
import {
  type GetGitStatusResponse,
  GitAuthorKind,
  type GitBranchItem,
  GitChangeKind,
  type GitCommitItem,
  type GitFileChangeItem,
  GitOperationKind,
  GitRefKind,
  type GitRepoItem,
  GitReposService as GitReposRpcService,
  NodeTargetSchema,
} from "@vantaloom/contracts"

import type {
  GitBranch,
  GitCommit,
  GitFileChange,
  GitOperation,
  GitRef,
  GitRepo,
  GitStatus,
} from "../../modules/git-repos/api"

export function createGitReposRpcClient(transport: WorkbenchTransport) {
  return transport.client(GitReposRpcService)
}
export type GitReposRpcClient = ReturnType<typeof createGitReposRpcClient>

export function nodeHeaders(nodeId: string): Record<string, string> | undefined {
  if (!nodeId || nodeId === "local") return undefined
  return { "X-Vantaloom-Node-Id": nodeId }
}

export function makeTarget(nodeId = "local") {
  return create(NodeTargetSchema, { nodeId: nodeId || "local" })
}

export interface RepoTargetMeta {
  readonly nodeId: string
  readonly serverRepoId: string
}

export function qualifyFrontendRepoId(cleanNodeId: string, rawServerRepoId: string): string {
  const node = cleanNodeId?.trim() || "local"
  if (node === "local" || !rawServerRepoId) return rawServerRepoId
  const prefix = `${node}:`
  return rawServerRepoId.startsWith(prefix) ? rawServerRepoId : `${prefix}${rawServerRepoId}`
}

export function splitQualifiedRepoId(frontendRepoId: string): { nodeId?: string; serverRepoId: string } {
  const doubleSep = frontendRepoId.indexOf("::")
  if (doubleSep > 0) {
    const nodeId = frontendRepoId.slice(0, doubleSep).trim()
    const serverRepoId = frontendRepoId.slice(doubleSep + 2)
    if (nodeId && serverRepoId) return { nodeId, serverRepoId }
  }
  const sep = frontendRepoId.indexOf(":")
  if (sep > 0) {
    const nodeId = frontendRepoId.slice(0, sep).trim()
    const serverRepoId = frontendRepoId.slice(sep + 1)
    if (nodeId && serverRepoId) return { nodeId, serverRepoId }
  }
  return { serverRepoId: frontendRepoId }
}

export function mapRepo(r: GitRepoItem, effectiveNodeId = "local"): GitRepo {
  const cleanNode = effectiveNodeId?.trim() || "local"
  return {
    id: qualifyFrontendRepoId(cleanNode, r.id),
    name: r.name,
    path: r.path,
    folder: r.folder,
    relative: r.relative,
    remote: r.remote
      ? {
          name: r.remote.name,
          host: r.remote.host,
          slug: r.remote.slug,
          url: r.remote.url,
        }
      : undefined,
    workspaceRoot: r.workspaceRoot || undefined,
  }
}

export function mapChange(c: GitFileChangeItem): GitFileChange {
  const status: GitFileChange["status"] =
    c.status === GitChangeKind.ADDED
      ? "added"
      : c.status === GitChangeKind.DELETED
        ? "deleted"
        : c.status === GitChangeKind.RENAMED
          ? "renamed"
          : "modified"
  return {
    path: c.path,
    status,
    additions: c.additions,
    deletions: c.deletions,
    oldPath: c.oldPath || undefined,
    binary: c.binary || undefined,
  }
}

export function mapRef(r: { kind: GitRefKind; name: string; current: boolean }): GitRef {
  const kind: GitRef["kind"] =
    r.kind === GitRefKind.REMOTE ? "remote" : r.kind === GitRefKind.TAG ? "tag" : "branch"
  return {
    kind,
    name: r.name,
    current: r.current || undefined,
  }
}

export function mapCommit(c: GitCommitItem): GitCommit {
  return {
    hash: c.hash,
    shortHash: c.shortHash,
    parents: c.parents,
    author: {
      name: c.author?.name ?? "",
      email: c.author?.email ?? "",
      kind:
        c.author?.kind === GitAuthorKind.AGENT
          ? "agent"
          : c.author?.kind === GitAuthorKind.HUMAN
            ? "human"
            : undefined,
    },
    at: Number(c.atUnixMs),
    subject: c.subject,
    body: c.body,
    refs: c.refs.map(mapRef),
  }
}

export function mapBranch(b: GitBranchItem): GitBranch {
  return {
    name: b.name,
    current: b.current,
    upstream: b.upstream || undefined,
    ahead: b.ahead,
    behind: b.behind,
    tip: b.tip,
    at: Number(b.atUnixMs),
    remoteOnly: b.remoteOnly || undefined,
  }
}

export function mapStatus(res: GetGitStatusResponse): GitStatus {
  let operation: GitOperation | undefined
  if (res.operation && res.operation.kind !== GitOperationKind.UNSPECIFIED) {
    const kind: GitOperation["kind"] =
      res.operation.kind === GitOperationKind.REBASE
        ? "rebase"
        : res.operation.kind === GitOperationKind.CHERRY_PICK
          ? "cherry-pick"
          : res.operation.kind === GitOperationKind.REVERT
            ? "revert"
            : "merge"
    operation = {
      kind,
      conflicts: res.operation.conflicts,
    }
  }
  return {
    branch: res.branch || undefined,
    head: res.head,
    headTag: res.headTag || undefined,
    upstream: res.upstream || undefined,
    ahead: res.ahead,
    behind: res.behind,
    unpushed: res.unpushed,
    incoming: res.incoming,
    defaultBranch: res.defaultBranch || "",
    base: res.base || undefined,
    changes: res.changes.map(mapChange),
    operation,
  }
}
