import assert from "node:assert/strict"
import test from "node:test"

import type { Context } from "@vantaloom/workbench-kernel"

import { FILES_EVENTS } from "../modules/companion-files/extension-points"
import type { MachineRef } from "../../../builtin.machine-files/ui/modules/machine-files/api"
import type { WorkspaceRoot } from "../modules/workspace-files/api"

import {
  buildFileTabOpenOptions,
  openFileRefCore,
  parseFileRefTarget,
  resolveFileTabWorkspaceRoot,
  resolveLocalImageUrlCore,
  revealFileRefCore,
} from "./file-ref-open-core"

const LOCAL_CANONICAL = "node-self-112233445566"

function normalizeNodeId(raw?: string | null): string {
  const clean = raw?.trim() || "local"
  return clean === "local" || clean === LOCAL_CANONICAL ? "local" : clean
}

function createMockContext(opts: {
  convMachine?: string
  roots: readonly WorkspaceRoot[]
  remoteFiles?: Record<string, Record<string, { kind: "text" | "image"; text?: string; url?: string }>>
}) {
  const readCalls: Array<{ machineId: string; path: string }> = []
  const openedTabs: Array<{ groupId: string; type: string; key?: string; params?: Record<string, unknown> }> = []
  const revealedPaths: string[] = []

  const ctx = {
    backend: {
      normalizeNodeId,
    },
    conversations: {
      get: () => ({ record: { machine: opts.convMachine } }),
    },
    workspaceFiles: {
      roots: () => opts.roots,
      ensureRoots: async () => opts.roots,
    },
    machineFiles: {
      subscribe: () => () => {},
      home: () => "/home/dev",
      list: () => undefined,
      isDirLoading: () => false,
      dirError: () => undefined,
      readFile: async (machine: MachineRef, fullPath: string) => {
        readCalls.push({ machineId: machine.id, path: fullPath })
        const entry = opts.remoteFiles?.[machine.id]?.[fullPath]
        if (!entry) {
          return { exists: false, tooLarge: false, kind: "text" as const, size: 0 }
        }
        return {
          exists: true,
          tooLarge: false,
          kind: entry.kind,
          text: entry.text,
          url: entry.url,
          size: (entry.text ?? entry.url ?? "").length,
        }
      },
    },
    tabs: {
      setPaneOpen: () => {},
      open: (groupId: string, type: string, openOpts?: { key?: string; params?: Record<string, unknown> }) => {
        openedTabs.push({ groupId, type, key: openOpts?.key, params: openOpts?.params })
        return "tab-1"
      },
      update: () => {},
    },
    emit: (event: string, payload: unknown) => {
      if (event === FILES_EVENTS.reveal && typeof payload === "string") {
        revealedPaths.push(payload)
      }
    },
  } as unknown as Context

  return { ctx, readCalls, openedTabs, revealedPaths }
}

test("MEDIUM-4: parseFileRefTarget normalizes machine:// nodeId and extracts native POSIX/Windows paths", () => {
  assert.deepEqual(
    parseFileRefTarget("machine://node-peer-b/srv/app/src/index.ts", "local", normalizeNodeId),
    {
      machine: { id: "node-peer-b" },
      cleanNode: "node-peer-b",
      targetPath: "/srv/app/src/index.ts",
    }
  )

  assert.deepEqual(
    parseFileRefTarget(`machine://${LOCAL_CANONICAL}/D:\\repo\\src\\main.ts`, "local", normalizeNodeId),
    {
      machine: { id: "local" },
      cleanNode: "local",
      targetPath: "D:\\repo\\src\\main.ts",
    }
  )

  assert.deepEqual(parseFileRefTarget("src/index.ts", LOCAL_CANONICAL, normalizeNodeId), {
    machine: { id: "local" },
    cleanNode: "local",
    targetPath: "src/index.ts",
  })
})

test("MEDIUM-4: openFileRef, revealFileRef, and resolveLocalImageUrl route machine://node-peer-b/srv/app/src/index.ts strictly to node-peer-b", async () => {
  const errors: string[] = []
  const { ctx, readCalls, openedTabs, revealedPaths } = createMockContext({
    // Conversation runs on "local", and BOTH "local" and "node-peer-b" mount "/srv/app"!
    convMachine: undefined,
    roots: [
      { id: "ws-app-local", name: "app", displayPath: "/srv/app" },
      { id: "node-peer-b:ws-app-remote", name: "app", displayPath: "/srv/app", machine: "node-peer-b" },
    ],
    remoteFiles: {
      "node-peer-b": {
        "/srv/app/src/index.ts": { kind: "text", text: "export const peerB = true\n" },
        "/tmp/plot.png": { kind: "image", url: "data:image/png;base64,AAA" },
      },
      local: {
        "/srv/app/src/index.ts": { kind: "text", text: "export const local = true\n" },
      },
    },
  })

  // 1. openFileRef on machine://node-peer-b/srv/app/src/index.ts probes node-peer-b and binds node-peer-b's rootId
  await openFileRefCore(
    ctx,
    "conv-1",
    { path: "machine://node-peer-b/srv/app/src/index.ts", line: 24 },
    (msg) => errors.push(msg)
  )
  assert.equal(errors.length, 0)
  assert.deepEqual(readCalls, [{ machineId: "node-peer-b", path: "/srv/app/src/index.ts" }])
  assert.equal(openedTabs.length, 1)
  assert.equal(openedTabs[0]!.key, "node-peer-b:/srv/app/src/index.ts")
  assert.equal(openedTabs[0]!.params?.path, "/srv/app/src/index.ts")
  assert.equal(openedTabs[0]!.params?.rootId, "node-peer-b:ws-app-remote")
  assert.equal(openedTabs[0]!.params?.machine, "node-peer-b")
  assert.equal(openedTabs[0]!.params?.line, 24)

  // 2. Canonical local machine://<LOCAL_CANONICAL>/... normalizes to "local" (omits params.machine, binds local rootId)
  readCalls.length = 0
  await openFileRefCore(
    ctx,
    "conv-1",
    { path: `machine://${LOCAL_CANONICAL}/srv/app/src/index.ts` },
    (msg) => errors.push(msg)
  )
  assert.equal(errors.length, 0)
  assert.deepEqual(readCalls, [{ machineId: "local", path: "/srv/app/src/index.ts" }])
  assert.equal(openedTabs.length, 2)
  assert.equal(openedTabs[1]!.key, "/srv/app/src/index.ts")
  assert.equal(openedTabs[1]!.params?.rootId, "ws-app-local")
  assert.equal(openedTabs[1]!.params?.machine, undefined)

  // 3. revealFileRef on machine://node-peer-b/srv/app/src/index.ts probes node-peer-b and emits reveal
  readCalls.length = 0
  await revealFileRefCore(
    ctx,
    "conv-1",
    { path: "machine://node-peer-b/srv/app/src/index.ts" },
    (msg) => errors.push(msg)
  )
  assert.equal(errors.length, 0)
  assert.deepEqual(readCalls, [{ machineId: "node-peer-b", path: "/srv/app/src/index.ts" }])
  assert.deepEqual(revealedPaths, ["/srv/app/src/index.ts"])

  // 4. revealFileRef on an unmounted machine ("node-peer-c") must NOT falsely match local's "/srv/app" root!
  await revealFileRefCore(
    ctx,
    "conv-1",
    { path: "machine://node-peer-c/srv/app/src/index.ts" },
    (msg) => errors.push(msg)
  )
  assert.equal(errors.length, 1)
  assert.equal(revealedPaths.length, 1)

  // 5. resolveLocalImageUrl on machine://node-peer-b/tmp/plot.png reads from node-peer-b
  const imgUrl = await resolveLocalImageUrlCore(ctx, "conv-1", "machine://node-peer-b/tmp/plot.png")
  assert.equal(imgUrl, "data:image/png;base64,AAA")
})

test("MEDIUM-2: FileTab openHere preserves rootId, machine, and qualified tab key when switching files in a remote workspace root", () => {
  const roots: WorkspaceRoot[] = [
    { id: "ws-local", name: "local-app", displayPath: "D:\\local-app" },
    { id: "node-peer-b:ws-remote", name: "remote-app", displayPath: "/srv/remote-app", machine: "node-peer-b" },
  ]
  const isAbs = (p: string) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith("\\\\") || p.startsWith("/")

  // 1. Navigating via openHere inside remote root preserves rootId, machine, and qualified key
  const remoteOpenHere = buildFileTabOpenOptions({
    path: "src/components/Button.tsx",
    rootId: roots[1]!.id,
    machine: roots[1]!.machine,
    replaceTabId: "tab-remote-1",
    normalizeNodeId,
  })
  assert.equal(remoteOpenHere.key, "node-peer-b:src/components/Button.tsx")
  assert.equal(remoteOpenHere.replace, "tab-remote-1")
  assert.deepEqual(remoteOpenHere.params, {
    path: "src/components/Button.tsx",
    rootId: "node-peer-b:ws-remote",
    machine: "node-peer-b",
  })

  // FileTabView resolves the replaced tab strictly to the remote workspace root (never falling back to roots[0]!)
  const resolvedRemote = resolveFileTabWorkspaceRoot(roots, remoteOpenHere.params, isAbs)
  assert.equal(resolvedRemote.root?.id, "node-peer-b:ws-remote")
  assert.equal(resolvedRemote.root?.machine, "node-peer-b")
  const stale = { ...remoteOpenHere.params, rootId: roots[0]!.id }
  assert.equal(resolveFileTabWorkspaceRoot(roots, stale, isAbs).root, undefined)

  // 2. Navigating via openHere inside local root keeps unqualified key and omits params.machine
  const localOpenHere = buildFileTabOpenOptions({
    path: "src/index.ts",
    rootId: roots[0]!.id,
    machine: roots[0]!.machine,
    replaceTabId: "tab-local-1",
    normalizeNodeId,
  })
  assert.equal(localOpenHere.key, "src/index.ts")
  assert.equal(localOpenHere.replace, "tab-local-1")
  assert.deepEqual(localOpenHere.params, {
    path: "src/index.ts",
    rootId: "ws-local",
  })
  assert.equal(resolveFileTabWorkspaceRoot(roots, localOpenHere.params, isAbs).root?.id, "ws-local")
})
