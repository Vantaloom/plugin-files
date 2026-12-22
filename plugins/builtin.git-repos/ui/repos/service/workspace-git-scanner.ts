import { create } from "@bufbuild/protobuf"
import {
  GitFolderInputSchema,
  GitScanState,
  ScanGitReposRequestSchema,
} from "@vantaloom/contracts"

import type { WorkspaceFilesService, WorkspaceRoot } from "../../../../builtin.workspace-files/ui/modules/workspace-files/api"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import type { GitRepo, GitScan } from "../../modules/git-repos/api"
import { NS } from "../i18n"
import { type GitReposRpcClient, makeTarget, mapRepo, nodeHeaders } from "./proto-mappers"

export type WorkspaceGitReader = Pick<
  WorkspaceFilesService,
  "roots" | "gitChanges" | "allBoundRootsSignature"
>

/**
 * Computes a live Git dirty signature across ALL tracked conversations (`trackedConversationIds`)
 * by calling `workspaceFiles.roots(convId)` per active conversation (never `roots(null)`!).
 */
export function computeWorkspaceGitSignature(
  workspaceFiles: WorkspaceGitReader,
  trackedConversationIds: Iterable<string>
): string {
  const seenRoots = new Map<string, WorkspaceRoot>()
  const convIds = [...trackedConversationIds].sort()
  for (const convId of convIds) {
    for (const r of workspaceFiles.roots(convId)) {
      seenRoots.set(r.id, r)
    }
  }
  const parts: string[] = []
  for (const [rootId, r] of [...seenRoots.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const changes = workspaceFiles.gitChanges(rootId, "uncommitted")
    parts.push(
      `${rootId}@${r.machine ?? "local"}[${changes.map((c) => `${c.status}:${c.path}:${c.additions ?? 0}:${c.deletions ?? 0}`).join(",")}]`
    )
  }
  const boundSig = workspaceFiles.allBoundRootsSignature?.() ?? ""
  return boundSig ? `${parts.join("||")}@@${boundSig}` : parts.join("||")
}

export interface ScanNodesOutcome {
  readonly scan: GitScan
  readonly repoNodes: ReadonlyArray<{
    readonly repo: GitRepo
    readonly nodeId: string
    readonly serverRepoId: string
  }>
}

/**
 * Scans Git repositories across all workspace roots of a conversation, routing remote nodes
 * via `X-Vantaloom-Node-Id`, qualifying remote `repo.id`s per node so identical paths on
 * different machines never collide, and returning `{ state: "failed", message }` on any RPC failure.
 */
export async function scanConversationGitNodes(params: {
  conversationId: string
  conversationMachine: string
  roots: readonly WorkspaceRoot[]
  forceRescan: boolean
  rpc: GitReposRpcClient
  normalizeNodeId?: (id?: string) => string
}): Promise<ScanNodesOutcome> {
  const { conversationId, conversationMachine, roots, forceRescan, rpc, normalizeNodeId } = params
  const norm = normalizeNodeId ?? ((id?: string) => id?.trim() || "local")
  const cleanConvMachine = norm(conversationMachine)
  const rootsByNode = new Map<string, WorkspaceRoot[]>()
  for (const r of roots) {
    const nodeId = norm(r.machine || cleanConvMachine)
    const bucket = rootsByNode.get(nodeId) ?? []
    bucket.push(r)
    rootsByNode.set(nodeId, bucket)
  }
  if (rootsByNode.size === 0) {
    rootsByNode.set(cleanConvMachine, [])
  }

  try {
    const mergedRepos: GitRepo[] = []
    const repoNodes: Array<{ repo: GitRepo; nodeId: string; serverRepoId: string }> = []
    const mergedPlainFolders: string[] = []
    let latestScannedAt = 0
    let sawNoGit = false
    let sawReady = false

    for (const [nodeId, nodeRoots] of rootsByNode) {
      const res = await rpc.scanGitRepos(
        create(ScanGitReposRequestSchema, {
          target: makeTarget(nodeId),
          conversationId,
          forceRescan,
          folders: nodeRoots.map((r) =>
            create(GitFolderInputSchema, {
              workspaceRootId: r.id,
              name: r.name,
              path: r.displayPath,
            })
          ),
        }),
        { headers: nodeHeaders(nodeId) }
      )

      if (res.state === GitScanState.FAILED) {
        return {
          scan: {
            state: "failed",
            message: res.errorMessage || t(NS, "error.scanFailed"),
          },
          repoNodes: [],
        }
      }
      if (res.state === GitScanState.NO_GIT) {
        sawNoGit = true
        continue
      }

      sawReady = true
      for (const rawRepo of res.repos) {
        const rp = mapRepo(rawRepo, nodeId)
        mergedRepos.push(rp)
        repoNodes.push({ repo: rp, nodeId, serverRepoId: rawRepo.id })
      }
      mergedPlainFolders.push(...res.plainFolders)
      latestScannedAt = Math.max(latestScannedAt, Number(res.scannedAtUnixMs) || 0)
    }

    if (sawNoGit && !sawReady) {
      return { scan: { state: "no-git" }, repoNodes: [] }
    }

    return {
      scan: {
        state: "ready",
        repos: mergedRepos,
        plainFolders: mergedPlainFolders,
        scannedAt: latestScannedAt || Date.now(),
      },
      repoNodes,
    }
  } catch (err) {
    return {
      scan: {
        state: "failed",
        message: err instanceof Error ? err.message : t(NS, "error.scanFailed"),
      },
      repoNodes: [],
    }
  }
}
