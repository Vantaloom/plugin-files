import { create } from "@bufbuild/protobuf"
import {
  GetGitCommitDiffRequestSchema,
  GetGitCommitRequestSchema,
  GetGitStatusRequestSchema,
  GetGitWorkingDiffRequestSchema,
  ListGitBranchesRequestSchema,
  PageRequestSchema,
} from "@vantaloom/contracts"

import type { GitBranch, GitCommitDetail, GitStatus } from "../../modules/git-repos/api"
import {
  type GitReposRpcClient,
  makeTarget,
  mapBranch,
  mapChange,
  mapCommit,
  mapStatus,
  nodeHeaders,
  splitQualifiedRepoId,
} from "./proto-mappers"

export const NO_BRANCHES: readonly GitBranch[] = Object.freeze([])

export interface RepoQueryCacheDeps {
  isConnected: () => boolean
  isKnownRepo: (repoId: string) => boolean
  nodeForRepo: (repoId: string) => string
  serverRepoIdForRepo?: (repoId: string) => string
  rpc: () => GitReposRpcClient
  withRegistration?: <T>(repoId: string, read: () => Promise<T>) => Promise<T>
  emit: () => void
}

/**
 * Non-poisoning query cache for Git status, branches, commit details, and diffs.
 * Transient RPC failures record transient error flags instead of caching `undefined` / `[]`
 * permanently, so retries, workspace updates, and `rescan` recover cleanly.
 */
export class GitRepoQueryCache {
  private readonly statusCache = new Map<string, GitStatus | undefined>()
  private readonly statusErrors = new Map<string, string>()
  private readonly inflightStatus = new Map<string, Promise<void>>()

  private readonly branchesCache = new Map<string, readonly GitBranch[]>()
  private readonly branchesErrors = new Map<string, string>()
  private readonly inflightBranches = new Map<string, Promise<void>>()

  private readonly detailCache = new Map<string, GitCommitDetail | undefined>()
  private readonly detailErrors = new Map<string, string>()
  private readonly inflightDetails = new Map<string, Promise<void>>()

  private readonly commitDiffCache = new Map<string, string | undefined>()
  private readonly commitDiffErrors = new Map<string, string>()
  private readonly inflightCommitDiffs = new Map<string, Promise<void>>()

  private readonly workingDiffCache = new Map<string, string | undefined>()
  private readonly workingDiffErrors = new Map<string, string>()
  private readonly inflightWorkingDiffs = new Map<string, Promise<void>>()

  private readonly deps: RepoQueryCacheDeps

  constructor(deps: RepoQueryCacheDeps) {
    this.deps = deps
  }

  private read<T>(repoId: string, read: () => Promise<T>): Promise<T> {
    return this.deps.withRegistration ? this.deps.withRegistration(repoId, read) : read()
  }

  private wireRepoId(repoId: string): string {
    return this.deps.serverRepoIdForRepo
      ? this.deps.serverRepoIdForRepo(repoId)
      : splitQualifiedRepoId(repoId).serverRepoId
  }

  clear(): void {
    this.statusCache.clear()
    this.statusErrors.clear()
    this.branchesCache.clear()
    this.branchesErrors.clear()
    this.detailCache.clear()
    this.detailErrors.clear()
    this.commitDiffCache.clear()
    this.commitDiffErrors.clear()
    this.workingDiffCache.clear()
    this.workingDiffErrors.clear()
  }

  clearTransientErrors(): void {
    this.statusErrors.clear()
    this.branchesErrors.clear()
    this.detailErrors.clear()
    this.commitDiffErrors.clear()
    this.workingDiffErrors.clear()
  }

  refreshActiveGitState(): void {
    const activeWorkingKeys = [
      ...new Set([...this.workingDiffCache.keys(), ...this.workingDiffErrors.keys()]),
    ]
    this.workingDiffCache.clear()
    this.workingDiffErrors.clear()
    for (const key of activeWorkingKeys) {
      const sepIdx = key.indexOf("::")
      if (sepIdx > 0 && this.deps.isKnownRepo(key.slice(0, sepIdx))) {
        void this.fetchWorkingDiff(key.slice(0, sepIdx), key.slice(sepIdx + 2), true)
      }
    }
    for (const repoId of new Set([...this.statusCache.keys(), ...this.statusErrors.keys()])) {
      if (this.deps.isKnownRepo(repoId)) void this.fetchStatus(repoId, true)
    }
    for (const repoId of new Set([...this.branchesCache.keys(), ...this.branchesErrors.keys()])) {
      if (this.deps.isKnownRepo(repoId)) void this.fetchBranches(repoId, true)
    }
  }

  fetchStatus(repoId: string, force = false): Promise<void> {
    if (!force) {
      const active = this.inflightStatus.get(repoId)
      if (active) return active
    }
    const nodeId = this.deps.nodeForRepo(repoId)
    const serverRepoId = this.wireRepoId(repoId)
    const p = (async () => {
      try {
        const res = await this.read(repoId, () => this.deps.rpc().getGitStatus(
          create(GetGitStatusRequestSchema, {
            target: makeTarget(nodeId),
            repoId: serverRepoId,
          }),
          { headers: nodeHeaders(nodeId) }
        ))
        this.statusErrors.delete(repoId)
        this.statusCache.set(repoId, res.exists ? mapStatus(res) : undefined)
        this.deps.emit()
      } catch (err) {
        this.statusErrors.set(repoId, err instanceof Error ? err.message : String(err))
        this.deps.emit()
      }
    })().finally(() => {
      if (this.inflightStatus.get(repoId) === p) this.inflightStatus.delete(repoId)
      this.deps.emit()
    })
    this.inflightStatus.set(repoId, p)
    return p
  }

  fetchBranches(repoId: string, force = false): Promise<void> {
    if (!force) {
      const active = this.inflightBranches.get(repoId)
      if (active) return active
    }
    const nodeId = this.deps.nodeForRepo(repoId)
    const serverRepoId = this.wireRepoId(repoId)
    const p = (async () => {
      try {
        const res = await this.read(repoId, () => this.deps.rpc().listGitBranches(
          create(ListGitBranchesRequestSchema, {
            target: makeTarget(nodeId),
            repoId: serverRepoId,
            page: create(PageRequestSchema, { limit: 500 }),
          }),
          { headers: nodeHeaders(nodeId) }
        ))
        this.branchesErrors.delete(repoId)
        this.branchesCache.set(repoId, res.branches.map(mapBranch))
        this.deps.emit()
      } catch (err) {
        this.branchesErrors.set(repoId, err instanceof Error ? err.message : String(err))
        this.deps.emit()
      }
    })().finally(() => {
      if (this.inflightBranches.get(repoId) === p) this.inflightBranches.delete(repoId)
      this.deps.emit()
    })
    this.inflightBranches.set(repoId, p)
    return p
  }

  fetchDetail(repoId: string, hash: string, force = false): Promise<void> {
    const key = `${repoId}::${hash}`
    if (!force) {
      const active = this.inflightDetails.get(key)
      if (active) return active
    }
    const nodeId = this.deps.nodeForRepo(repoId)
    const serverRepoId = this.wireRepoId(repoId)
    const p = (async () => {
      try {
        const res = await this.read(repoId, () => this.deps.rpc().getGitCommit(
          create(GetGitCommitRequestSchema, {
            target: makeTarget(nodeId),
            repoId: serverRepoId,
            hash,
          }),
          { headers: nodeHeaders(nodeId) }
        ))
        this.detailErrors.delete(key)
        this.detailCache.set(
          key,
          res.exists && res.commit
            ? {
                commit: mapCommit(res.commit),
                files: res.files.map(mapChange),
              }
            : undefined
        )
        this.deps.emit()
      } catch (err) {
        this.detailErrors.set(key, err instanceof Error ? err.message : String(err))
        this.deps.emit()
      }
    })().finally(() => {
      if (this.inflightDetails.get(key) === p) this.inflightDetails.delete(key)
      this.deps.emit()
    })
    this.inflightDetails.set(key, p)
    return p
  }

  fetchCommitDiff(repoId: string, hash: string, path: string, force = false): Promise<void> {
    const key = `${repoId}::${hash}::${path}`
    if (!force) {
      const active = this.inflightCommitDiffs.get(key)
      if (active) return active
    }
    const nodeId = this.deps.nodeForRepo(repoId)
    const serverRepoId = this.wireRepoId(repoId)
    const p = (async () => {
      try {
        const res = await this.read(repoId, () => this.deps.rpc().getGitCommitDiff(
          create(GetGitCommitDiffRequestSchema, {
            target: makeTarget(nodeId),
            repoId: serverRepoId,
            hash,
            path,
          }),
          { headers: nodeHeaders(nodeId) }
        ))
        this.commitDiffErrors.delete(key)
        this.commitDiffCache.set(key, res.exists && !res.binary && res.diff ? res.diff : undefined)
        this.deps.emit()
      } catch (err) {
        this.commitDiffErrors.set(key, err instanceof Error ? err.message : String(err))
        this.deps.emit()
      }
    })().finally(() => {
      if (this.inflightCommitDiffs.get(key) === p) this.inflightCommitDiffs.delete(key)
      this.deps.emit()
    })
    this.inflightCommitDiffs.set(key, p)
    return p
  }

  fetchWorkingDiff(repoId: string, path: string, force = false): Promise<void> {
    const key = `${repoId}::${path}`
    if (!force) {
      const active = this.inflightWorkingDiffs.get(key)
      if (active) return active
    }
    const nodeId = this.deps.nodeForRepo(repoId)
    const serverRepoId = this.wireRepoId(repoId)
    const p = (async () => {
      try {
        const res = await this.read(repoId, () => this.deps.rpc().getGitWorkingDiff(
          create(GetGitWorkingDiffRequestSchema, {
            target: makeTarget(nodeId),
            repoId: serverRepoId,
            path,
          }),
          { headers: nodeHeaders(nodeId) }
        ))
        this.workingDiffErrors.delete(key)
        this.workingDiffCache.set(key, res.exists && !res.binary && res.diff ? res.diff : undefined)
        this.deps.emit()
      } catch (err) {
        this.workingDiffErrors.set(key, err instanceof Error ? err.message : String(err))
        this.deps.emit()
      }
    })().finally(() => {
      if (this.inflightWorkingDiffs.get(key) === p) this.inflightWorkingDiffs.delete(key)
      this.deps.emit()
    })
    this.inflightWorkingDiffs.set(key, p)
    return p
  }

  status(repoId: string): GitStatus | undefined {
    if (this.statusCache.has(repoId)) return this.statusCache.get(repoId)
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId) || this.statusErrors.has(repoId)) {
      return undefined
    }
    void this.fetchStatus(repoId)
    return undefined
  }

  isStatusLoading(repoId: string): boolean {
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId)) return false
    if (this.inflightStatus.has(repoId)) return !this.statusCache.has(repoId)
    if (!this.statusCache.has(repoId) && !this.statusErrors.has(repoId)) {
      void this.fetchStatus(repoId)
      return true
    }
    return false
  }

  branches(repoId: string): readonly GitBranch[] {
    const cached = this.branchesCache.get(repoId)
    if (cached !== undefined) return cached
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId) || this.branchesErrors.has(repoId)) {
      return NO_BRANCHES
    }
    void this.fetchBranches(repoId)
    return NO_BRANCHES
  }

  isBranchesLoading(repoId: string): boolean {
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId)) return false
    if (this.inflightBranches.has(repoId)) return !this.branchesCache.has(repoId)
    if (!this.branchesCache.has(repoId) && !this.branchesErrors.has(repoId)) {
      void this.fetchBranches(repoId)
      return true
    }
    return false
  }

  commit(repoId: string, hash: string): GitCommitDetail | undefined {
    const key = `${repoId}::${hash}`
    if (this.detailCache.has(key)) return this.detailCache.get(key)
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId) || this.detailErrors.has(key)) {
      return undefined
    }
    void this.fetchDetail(repoId, hash)
    return undefined
  }

  isCommitLoading(repoId: string, hash: string): boolean {
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId)) return false
    const key = `${repoId}::${hash}`
    if (this.inflightDetails.has(key)) return !this.detailCache.has(key)
    if (!this.detailCache.has(key) && !this.detailErrors.has(key)) {
      void this.fetchDetail(repoId, hash)
      return true
    }
    return false
  }

  commitDiff(repoId: string, hash: string, path: string): string | undefined {
    const key = `${repoId}::${hash}::${path}`
    if (this.commitDiffCache.has(key)) return this.commitDiffCache.get(key)
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId) || this.commitDiffErrors.has(key)) {
      return undefined
    }
    void this.fetchCommitDiff(repoId, hash, path)
    return undefined
  }

  isCommitDiffLoading(repoId: string, hash: string, path: string): boolean {
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId)) return false
    const key = `${repoId}::${hash}::${path}`
    if (this.inflightCommitDiffs.has(key)) return !this.commitDiffCache.has(key)
    if (!this.commitDiffCache.has(key) && !this.commitDiffErrors.has(key)) {
      void this.fetchCommitDiff(repoId, hash, path)
      return true
    }
    return false
  }

  workingDiff(repoId: string, path: string): string | undefined {
    const key = `${repoId}::${path}`
    if (this.workingDiffCache.has(key)) return this.workingDiffCache.get(key)
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId) || this.workingDiffErrors.has(key)) {
      return undefined
    }
    void this.fetchWorkingDiff(repoId, path)
    return undefined
  }

  isWorkingDiffLoading(repoId: string, path: string): boolean {
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId)) return false
    const key = `${repoId}::${path}`
    if (this.inflightWorkingDiffs.has(key)) return !this.workingDiffCache.has(key)
    if (!this.workingDiffCache.has(key) && !this.workingDiffErrors.has(key)) {
      void this.fetchWorkingDiff(repoId, path)
      return true
    }
    return false
  }
}
