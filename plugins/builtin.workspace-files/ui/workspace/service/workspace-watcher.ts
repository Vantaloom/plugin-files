import { create } from "@bufbuild/protobuf"
import { WatchWorkspaceRequestSchema } from "@vantaloom/contracts"

import {
  makeTarget,
  nodeHeaders,
  qualifyFrontendRootId,
  splitQualifiedRootId,
  type WorkspaceRpcClient,
} from "./file-read-cache"

const BASE_BACKOFF_MS = 500
const MAX_BACKOFF_MS = 15_000

export interface WorkspaceWatcherDeps {
  isConnected: () => boolean
  rpc: () => WorkspaceRpcClient
  nodeForRoot: (rootId: string) => string
  serverRootIdForRoot?: (rootId: string) => string
  onDelta: (rootId: string, fullRescan: boolean, changedDirs: readonly string[], gitDirty: boolean) => void
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>
  clearTimeoutFn?: (id: ReturnType<typeof globalThis.setTimeout>) => void
}

interface RootWatchEntry {
  rootId: string
  revision: bigint
  attempt: number
  abort: AbortController | null
  reconnectTimer: ReturnType<typeof globalThis.setTimeout> | null
}

/**
 * Manages server-streamed `WatchWorkspace` subscriptions per frontend-qualified workspace root
 * with remote `X-Vantaloom-Node-Id` routing and exponential-backoff auto-reconnect
 * whenever a stream drops while the backend connection remains up.
 */
export class WorkspaceWatcherManager {
  private readonly entries = new Map<string, RootWatchEntry>()
  private readonly deps: WorkspaceWatcherDeps
  private readonly setTimeoutFn: (fn: () => void, ms: number) => ReturnType<typeof globalThis.setTimeout>
  private readonly clearTimeoutFn: (id: ReturnType<typeof globalThis.setTimeout>) => void

  constructor(deps: WorkspaceWatcherDeps) {
    this.deps = deps
    this.setTimeoutFn = deps.setTimeoutFn ?? ((fn, ms) => globalThis.setTimeout(fn, ms))
    this.clearTimeoutFn = deps.clearTimeoutFn ?? ((id) => globalThis.clearTimeout(id))
  }

  private wireRootId(rootId: string): string {
    return this.deps.serverRootIdForRoot
      ? this.deps.serverRootIdForRoot(rootId)
      : splitQualifiedRootId(rootId).serverRootId
  }

  updateRevision(rootId: string, revision: bigint): void {
    const entry = this.entries.get(rootId)
    if (entry && revision > entry.revision) {
      entry.revision = revision
    }
  }

  ensureWatch(rootId: string, initialRevision: bigint): void {
    let entry = this.entries.get(rootId)
    if (!entry) {
      entry = {
        rootId,
        revision: initialRevision,
        attempt: 0,
        abort: null,
        reconnectTimer: null,
      }
      this.entries.set(rootId, entry)
    } else if (initialRevision > entry.revision) {
      entry.revision = initialRevision
    }

    if (entry.abort || entry.reconnectTimer !== null) return
    this.openStream(entry)
  }

  stopRoot(rootId: string): void {
    const entry = this.entries.get(rootId)
    if (!entry) return
    this.entries.delete(rootId)
    if (entry.reconnectTimer !== null) {
      this.clearTimeoutFn(entry.reconnectTimer)
      entry.reconnectTimer = null
    }
    if (entry.abort) {
      entry.abort.abort()
      entry.abort = null
    }
  }

  stopAll(): void {
    for (const rootId of [...this.entries.keys()]) {
      this.stopRoot(rootId)
    }
  }

  get activeWatchCount(): number {
    return this.entries.size
  }

  watchedRootIds(): string[] {
    return [...this.entries.keys()]
  }

  private openStream(entry: RootWatchEntry): void {
    if (!this.deps.isConnected()) return
    if (this.entries.get(entry.rootId) !== entry) return

    const ctrl = new AbortController()
    entry.abort = ctrl
    const nodeId = this.deps.nodeForRoot(entry.rootId)
    const serverRootId = this.wireRootId(entry.rootId)

    void (async () => {
      try {
        const stream = this.deps.rpc().watchWorkspace(
          create(WatchWorkspaceRequestSchema, {
            target: makeTarget(nodeId),
            rootId: serverRootId,
            sinceRevision: entry.revision,
          }),
          {
            signal: ctrl.signal,
            headers: nodeHeaders(nodeId),
          }
        )
        for await (const ev of stream) {
          if (ctrl.signal.aborted) break
          entry.attempt = 0
          if (ev.treeRevision > entry.revision) {
            entry.revision = ev.treeRevision
          }
          const frontendRootId = ev.rootId ? qualifyFrontendRootId(nodeId, ev.rootId) : entry.rootId
          this.deps.onDelta(frontendRootId, ev.fullRescan, ev.changedDirs, ev.gitDirty)
        }
      } catch {
        // Handled in finally via exponential-backoff auto-reconnect when still connected
      } finally {
        if (entry.abort === ctrl) {
          entry.abort = null
        }
        if (!ctrl.signal.aborted && this.entries.get(entry.rootId) === entry && this.deps.isConnected()) {
          this.scheduleReconnect(entry)
        }
      }
    })()
  }

  private scheduleReconnect(entry: RootWatchEntry): void {
    if (entry.reconnectTimer !== null) return
    const delay = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** entry.attempt)
    entry.attempt += 1
    entry.reconnectTimer = this.setTimeoutFn(() => {
      entry.reconnectTimer = null
      if (this.entries.get(entry.rootId) !== entry || !this.deps.isConnected()) return
      this.openStream(entry)
    }, delay)
  }
}
