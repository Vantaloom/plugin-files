import type { Context } from "@vantaloom/workbench-kernel"

import { FILES_EVENTS } from "../modules/companion-files/extension-points"
import type { FileRefRequest } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import type { MachineFilesService, MachineRef } from "../../../builtin.machine-files/ui/modules/machine-files/api"
import type { WorkspaceRoot } from "../modules/workspace-files/api"
import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import { canonicalPathInRoot, fileRefCandidates, rootContaining } from "./file-ref-resolve"
import { NS } from "./i18n"

const WAIT_MS = 10_000

export type ErrorReporter = (message: string) => void

function safeDecodePart(part: string): string {
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

function normalizeRemoteNativePath(rawPath: string): string {
  if (!rawPath) return "/"
  const hashIdx = rawPath.indexOf("#")
  const body = hashIdx >= 0 ? rawPath.slice(0, hashIdx) : rawPath
  const anchor = hashIdx >= 0 ? rawPath.slice(hashIdx) : ""
  const decodedBody = safeDecodePart(body)
  const stripped = decodedBody.replace(/^\/+/, "")
  if (/^[A-Za-z]:/.test(stripped)) {
    const win = stripped.length === 2 ? `${stripped}\\` : stripped
    return `${win}${anchor}`
  }
  if (decodedBody.startsWith("\\\\") || decodedBody.startsWith("/")) {
    return `${decodedBody}${anchor}`
  }
  return `/${decodedBody}${anchor}`
}

/**
 * Parses `machine://<nodeId>/<nativePath>` (or `vantaloom://<nodeId>/<nativePath>`),
 * normalizing `<nodeId>` via `normalizeNodeId` and falling back to `defaultNodeId` for plain paths.
 */
export function parseFileRefTarget(
  rawPath: string,
  defaultNodeId: string,
  normalizeNodeId?: (id?: string | null) => string
): { machine: MachineRef; cleanNode: string; targetPath: string } {
  const norm = normalizeNodeId ?? ((id?: string | null) => id?.trim() || "local")
  const trimmed = rawPath.trim()
  const lower = trimmed.toLowerCase()
  let rest: string | null = null
  if (lower.startsWith("machine://")) {
    rest = trimmed.slice("machine://".length)
  } else if (
    lower.startsWith("vantaloom://") &&
    !lower.startsWith("vantaloom://sessions/") &&
    !lower.startsWith("vantaloom://machines/")
  ) {
    rest = trimmed.slice("vantaloom://".length)
  }

  if (rest === null) {
    const cleanNode = norm(defaultNodeId)
    return { machine: { id: cleanNode }, cleanNode, targetPath: rawPath }
  }

  const slash = rest.indexOf("/")
  const rawHost = slash < 0 ? rest : rest.slice(0, slash)
  const rawRelPath = slash < 0 ? "" : rest.slice(slash + 1)
  const decodedHost = (safeDecodePart(rawHost) || rawHost).trim() || "local"
  const cleanNode = norm(decodedHost)
  const targetPath = normalizeRemoteNativePath(rawRelPath)
  return { machine: { id: cleanNode }, cleanNode, targetPath }
}

function normalizeCtxNode(ctx: Context, nodeId?: string | null): string {
  return ctx.backend?.normalizeNodeId ? ctx.backend.normalizeNodeId(nodeId) : (nodeId?.trim() || "local")
}

export function resolveRefTarget(ctx: Context, groupId: string, rawPath: string, machineId?: string) {
  const convMachine = machineId || ctx.conversations.get(groupId)?.record?.machine || "local"
  return parseFileRefTarget(rawPath, convMachine, (id) => normalizeCtxNode(ctx, id))
}

function folderExists(files: MachineFilesService, machine: MachineRef, dir: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    let off = () => {}
    let done = false
    const timer = setTimeout(() => {
      done = true
      off()
      reject(new Error(t(NS, "fileRef.timeout")))
    }, WAIT_MS)
    const check = () => {
      if (done) return
      const listed = files.list(machine, dir)
      if (files.isDirLoading?.(machine, dir)) return
      done = true
      clearTimeout(timer)
      off()
      const error = files.dirError?.(machine, dir)
      if (error) reject(new Error(error))
      else resolve(listed !== undefined)
    }
    off = files.subscribe(check)
    check()
  })
}

async function probe(
  files: MachineFilesService,
  machine: MachineRef,
  full: string,
  folderHint: boolean
): Promise<"file" | "folder" | undefined> {
  if (folderHint) return (await folderExists(files, machine, full)) ? "folder" : undefined
  try {
    const content = await files.readFile(machine, full)
    return content.exists ? "file" : undefined
  } catch (err) {
    if (await folderExists(files, machine, full).catch(() => false)) return "folder"
    throw err
  }
}

function homeOf(files: MachineFilesService, machine: MachineRef): Promise<string | undefined> {
  const now = files.home(machine)
  if (now) return Promise.resolve(now)
  return new Promise((resolve) => {
    let off = () => {}
    const timer = setTimeout(() => {
      off()
      resolve(undefined)
    }, WAIT_MS)
    off = files.subscribe(() => {
      const home = files.home(machine)
      if (!home) return
      clearTimeout(timer)
      off()
      resolve(home)
    })
  })
}

function needsHome(path: string): boolean {
  const p = path.trim()
  return /^~[\\/]/.test(p) || /^(?:file:\/\/(?:localhost)?\/)?\/?(?:private\/tmp|var\/tmp|tmp)(?:\/|$)/i.test(p)
}

async function rootsForMachine(ctx: Context, groupId: string, cleanNode: string): Promise<readonly WorkspaceRoot[]> {
  const all = (await ctx.workspaceFiles.ensureRoots?.(groupId)) ?? ctx.workspaceFiles.roots(groupId)
  return all.filter((r) => normalizeCtxNode(ctx, r.machine) === cleanNode)
}

async function candidatesFor(
  ctx: Context,
  groupId: string,
  machine: MachineRef,
  cleanNode: string,
  path: string,
  roots?: readonly WorkspaceRoot[]
): Promise<string[]> {
  const [resolvedRoots, home] = await Promise.all([
    roots ? Promise.resolve(roots) : rootsForMachine(ctx, groupId, cleanNode),
    needsHome(path) ? homeOf(ctx.machineFiles, machine) : Promise.resolve(undefined),
  ])
  return fileRefCandidates(path, resolvedRoots, home)
}

export async function revealInFileManager(ctx: Context, conversationId: string, target: ReturnType<typeof resolveRefTarget>) {
  const { machine, cleanNode, targetPath } = target
  const paths = await candidatesFor(ctx, conversationId, machine, cleanNode, targetPath)
  if (!paths.length) throw new Error(t(NS, "fileRef.notFound", { path: targetPath }))
  await ctx.machineFiles.revealPath(machine, paths)
}

function formatReadError(path: string, err: unknown): string {
  return t(NS, "fileRef.readError", { path, reason: err instanceof Error ? err.message : String(err) })
}

let focusNonce = 0

export function buildFileTabOpenOptions(options: {
  path: string
  rootId?: string
  machine?: string
  replaceTabId?: string
  line?: number
  lineNonce?: number
  normalizeNodeId?: (id?: string | null) => string
}): { key: string; params: Record<string, unknown>; replace?: string } {
  const norm = options.normalizeNodeId ?? ((id?: string | null) => id?.trim() || "local")
  const cleanMachine = norm(options.machine)
  const isRemote = cleanMachine !== "local"
  const params: Record<string, unknown> = { path: options.path }
  if (options.rootId) params.rootId = options.rootId
  if (isRemote) params.machine = cleanMachine
  if (options.line) {
    params.line = options.line
    if (options.lineNonce !== undefined) params.lineNonce = options.lineNonce
  }
  return {
    key: isRemote ? `${cleanMachine}:${options.path}` : options.path,
    params,
    ...(options.replaceTabId ? { replace: options.replaceTabId } : {}),
  }
}

export function resolveFileTabWorkspaceRoot(
  roots: readonly WorkspaceRoot[],
  params: Readonly<Record<string, unknown>> | undefined,
  isAbsPath: (p: string) => boolean
): { rawPath: string; paramMachine?: string; inRoot?: WorkspaceRoot; root?: WorkspaceRoot } {
  const rawPath = typeof params?.path === "string" ? params.path : ""
  const paramRootId = typeof params?.rootId === "string" ? params.rootId : ""
  const paramMachine = typeof params?.machine === "string" ? params.machine : undefined
  const candidateRoots = paramMachine ? roots.filter((r) => (r.machine || "local") === paramMachine) : roots
  const explicitRoot = paramRootId ? candidateRoots.find((r) => r.id === paramRootId) : undefined
  const inRoot = explicitRoot ?? (isAbsPath(rawPath) ? rootContaining(rawPath, candidateRoots) : undefined)
  const root = inRoot ?? (paramRootId ? undefined : candidateRoots[0])
  return { rawPath, paramMachine, inRoot, root }
}

export async function openFileRefCore(
  ctx: Context,
  groupId: string,
  ref: FileRefRequest,
  reportError: ErrorReporter
): Promise<void> {
  const { machine, cleanNode, targetPath } = resolveRefTarget(ctx, groupId, ref.path)
  try {
    const roots = await rootsForMachine(ctx, groupId, cleanNode)
    for (const full of await candidatesFor(ctx, groupId, machine, cleanNode, targetPath, roots)) {
      const kind = await probe(ctx.machineFiles, machine, full, Boolean(ref.folder))
      const matched = rootContaining(full, roots)
      const canonical = matched ? canonicalPathInRoot(full, matched) : full
      if (kind === "folder") {
        if (matched) {
          ctx.emit(FILES_EVENTS.reveal, canonical)
          return
        }
        reportError(t(NS, "fileRef.notInFiles", { path: ref.path }))
        return
      }
      if (kind === "file") {
        const openOpts = buildFileTabOpenOptions({
          path: canonical,
          rootId: matched?.id,
          machine: cleanNode,
          line: ref.line,
          lineNonce: ref.line ? ++focusNonce : undefined,
        })
        ctx.tabs.setPaneOpen(true)
        const tabId = ctx.tabs.open(groupId, "file", openOpts)
        if (tabId) ctx.tabs.update(groupId, tabId, { params: openOpts.params })
        return
      }
    }
  } catch (err) {
    reportError(formatReadError(ref.path, err))
    return
  }
  reportError(t(NS, "fileRef.notFound", { path: ref.path }))
}

export async function revealFileRefCore(
  ctx: Context,
  groupId: string,
  ref: FileRefRequest,
  reportError: ErrorReporter
): Promise<void> {
  const { machine, cleanNode, targetPath } = resolveRefTarget(ctx, groupId, ref.path)
  try {
    const roots = await rootsForMachine(ctx, groupId, cleanNode)
    for (const full of await candidatesFor(ctx, groupId, machine, cleanNode, targetPath, roots)) {
      const matched = rootContaining(full, roots)
      if (!matched) continue
      if (await probe(ctx.machineFiles, machine, full, Boolean(ref.folder))) {
        ctx.emit(FILES_EVENTS.reveal, canonicalPathInRoot(full, matched))
        return
      }
    }
  } catch (err) {
    reportError(formatReadError(ref.path, err))
    return
  }
  reportError(t(NS, "fileRef.notInFiles", { path: ref.path }))
}

export async function resolveLocalImageUrlCore(
  ctx: Context,
  groupId: string,
  target: string
): Promise<string | undefined> {
  const { machine, cleanNode, targetPath } = resolveRefTarget(ctx, groupId, target)
  for (const full of await candidatesFor(ctx, groupId, machine, cleanNode, targetPath)) {
    const content = await ctx.machineFiles.readFile(machine, full)
    if (!content.exists || content.tooLarge) continue
    if (content.kind === "image" && content.url) return content.url
    if (
      content.kind === "text" &&
      content.text !== undefined &&
      (content.mime === "image/svg+xml" || /\.svg$/i.test(full))
    ) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(content.text)}`
    }
  }
  return undefined
}
