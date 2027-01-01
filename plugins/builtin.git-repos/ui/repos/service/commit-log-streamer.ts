import { create } from "@bufbuild/protobuf"
import { ListGitCommitsRequestSchema, PageRequestSchema } from "@vantaloom/contracts"

import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import type { GitCommit, GitLogProgress } from "../../modules/git-repos/api"
import { NS } from "../i18n"
import {
  type GitReposRpcClient,
  makeTarget,
  mapCommit,
  nodeHeaders,
  splitQualifiedRepoId,
} from "./proto-mappers"

export const NO_COMMITS: readonly GitCommit[] = Object.freeze([])
export const IDLE_LOG_PROGRESS: GitLogProgress = Object.freeze({ loading: false, loaded: 0, total: 0 })
export const INIT_LOG_PROGRESS: GitLogProgress = Object.freeze({ loading: true, loaded: 0, total: 0 })

export interface CommitLogStreamerDeps {
  isConnected: () => boolean
  isKnownRepo: (repoId: string) => boolean
  nodeForRepo: (repoId: string) => string
  serverRepoIdForRepo?: (repoId: string) => string
  rpc: () => GitReposRpcClient
  withRegistration?: <T>(repoId: string, read: () => Promise<T>) => Promise<T>
  toastError: (message: string) => void
  emit: () => void
}

/**
 * Streams topological Git commit history in progressive pages (300 first paint + 2,500 bulk pages).
 * Surfaces initial and mid-pagination errors honestly without faking `total = loaded` (100% done)
 * or permanently poisoning `logCache` on transient failures.
 */
export class GitCommitLogStreamer {
  private readonly logCache = new Map<string, readonly GitCommit[]>()
  private readonly logProgressCache = new Map<string, GitLogProgress>()
  private readonly logErrors = new Map<string, string>()
  private readonly logGen = new Map<string, symbol>()
  private readonly inflightLogs = new Map<string, Promise<void>>()
  private readonly deps: CommitLogStreamerDeps

  constructor(deps: CommitLogStreamerDeps) {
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
    this.logCache.clear()
    this.logProgressCache.clear()
    this.logErrors.clear()
    this.logGen.clear()
    this.inflightLogs.clear()
  }

  activeRepoIds(): string[] {
    return [...new Set([...this.logCache.keys(), ...this.logErrors.keys()])]
  }

  fetchLog(repoId: string, force = false): Promise<void> {
    if (!this.deps.isKnownRepo(repoId)) return Promise.resolve()
    if (!force) {
      const active = this.inflightLogs.get(repoId)
      if (active) return active
    }
    const gen = Symbol()
    this.logGen.set(repoId, gen)
    this.logErrors.delete(repoId)

    const prevCommits = this.logCache.get(repoId)
    const prevCount = prevCommits?.length ?? 0
    const prevTotal = Math.max(prevCount, this.logProgressCache.get(repoId)?.total ?? 0)
    this.logProgressCache.set(
      repoId,
      prevCount > 0
        ? Object.freeze({ loading: true, loaded: prevCount, total: prevTotal })
        : INIT_LOG_PROGRESS
    )

    const nodeId = this.deps.nodeForRepo(repoId)
    const serverRepoId = this.wireRepoId(repoId)
    let knownTotal = prevTotal

    const p = (async () => {
      try {
        const first = await this.read(repoId, () => this.deps.rpc().listGitCommits(
          create(ListGitCommitsRequestSchema, {
            target: makeTarget(nodeId),
            repoId: serverRepoId,
            page: create(PageRequestSchema, { limit: 300 }),
          }),
          { headers: nodeHeaders(nodeId) }
        ))
        if (this.logGen.get(repoId) !== gen) return

        let accum: GitCommit[] = first.commits.map(mapCommit)
        knownTotal = Math.max(accum.length, Number(first.pageMeta?.totalCount ?? 0))
        let hasMore = Boolean(first.pageMeta?.hasMore)
        this.logCache.set(repoId, accum)
        this.logProgressCache.set(
          repoId,
          Object.freeze({
            loading: hasMore,
            loaded: accum.length,
            total: hasMore ? knownTotal : accum.length,
          })
        )
        this.deps.emit()

        let cursor = first.pageMeta?.nextCursor ?? ""
        while (hasMore && cursor && this.logGen.get(repoId) === gen) {
          const nextRes = await this.read(repoId, () => this.deps.rpc().listGitCommits(
            create(ListGitCommitsRequestSchema, {
              target: makeTarget(nodeId),
              repoId: serverRepoId,
              page: create(PageRequestSchema, { cursor, limit: 2500 }),
            }),
            { headers: nodeHeaders(nodeId) }
          ))
          if (this.logGen.get(repoId) !== gen) return
          if (nextRes.commits.length === 0) break
          accum = [...accum, ...nextRes.commits.map(mapCommit)]
          knownTotal = Math.max(accum.length, Number(nextRes.pageMeta?.totalCount ?? knownTotal))
          hasMore = Boolean(nextRes.pageMeta?.hasMore)
          cursor = nextRes.pageMeta?.nextCursor ?? ""
          this.logCache.set(repoId, accum)
          this.logProgressCache.set(
            repoId,
            Object.freeze({
              loading: hasMore,
              loaded: accum.length,
              total: hasMore ? knownTotal : accum.length,
            })
          )
          this.deps.emit()
        }

        if (this.logGen.get(repoId) === gen) {
          this.logProgressCache.set(
            repoId,
            Object.freeze({ loading: false, loaded: accum.length, total: accum.length })
          )
          this.deps.emit()
        }
      } catch (err) {
        if (this.logGen.get(repoId) !== gen) return
        const msg = err instanceof Error ? err.message : String(err)
        this.logErrors.set(repoId, msg)
        const cur = this.logCache.get(repoId)?.length ?? 0
        // Preserve the true known total instead of faking total === cur (100% loaded)
        const reportedTotal = knownTotal > cur ? knownTotal : 0
        this.logProgressCache.set(
          repoId,
          Object.freeze({
            loading: false,
            loaded: cur,
            total: reportedTotal,
            error: msg,
          })
        )
        this.deps.toastError(t(NS, "error.loadCommits", { message: msg }))
        this.deps.emit()
      }
    })().finally(() => {
      if (this.inflightLogs.get(repoId) === p) this.inflightLogs.delete(repoId)
    })

    this.inflightLogs.set(repoId, p)
    return p
  }

  log(repoId: string): readonly GitCommit[] {
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId)) {
      return this.logCache.get(repoId) ?? NO_COMMITS
    }
    const cached = this.logCache.get(repoId)
    if (cached !== undefined) return cached
    if (!this.inflightLogs.has(repoId) && !this.logErrors.has(repoId)) {
      void this.fetchLog(repoId)
    }
    return NO_COMMITS
  }

  logProgress(repoId: string): GitLogProgress {
    if (!this.deps.isConnected() || !this.deps.isKnownRepo(repoId)) {
      return this.logProgressCache.get(repoId) ?? IDLE_LOG_PROGRESS
    }
    if (!this.logCache.has(repoId) && !this.inflightLogs.has(repoId) && !this.logErrors.has(repoId)) {
      void this.fetchLog(repoId)
    }
    return this.logProgressCache.get(repoId) ?? IDLE_LOG_PROGRESS
  }
}
