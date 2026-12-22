import * as React from "react"

import { useMachines } from "@vantaloom/plugin-sdk/plugins/shell/api"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "./i18n"

export type WorkspaceLocation = {
  machineId: string
  path: string
}

export function safeDecodeVfsComponent(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function normalizeVfsAbsolutePath(path: string): string {
  if (!path) return ""
  if (/^[A-Za-z]:(?:[\\/]|$)/.test(path)) return path
  const driveAfterSlash = /^\/+([A-Za-z]:(?:[\\/]|$).*)$/.exec(path)?.[1]
  if (driveAfterSlash) return driveAfterSlash
  if (path.startsWith("/") || path.startsWith("\\\\")) return path
  return `/${path}`
}

export function parseWorkspaceLocation(value: string): WorkspaceLocation {
  const trimmed = value.trim()
  const machineMatch = /^(?:machine|vantaloom):\/\/([^/]+)(?:\/(.*))?$/i.exec(trimmed)
  if (machineMatch) {
    const rawPath = machineMatch[2]
    return {
      machineId: safeDecodeVfsComponent(machineMatch[1] || "local"),
      path: normalizeVfsAbsolutePath(rawPath ? safeDecodeVfsComponent(rawPath) : "/"),
    }
  }
  const mountMatch = /^ftp:\/\/([^/]+)(?:\/(.*))?$/i.exec(trimmed)
  if (mountMatch) {
    const rawPath = mountMatch[2]
    return {
      machineId: `ftp:${safeDecodeVfsComponent(mountMatch[1] || "")}`,
      path: normalizeVfsAbsolutePath(rawPath ? safeDecodeVfsComponent(rawPath) : "/"),
    }
  }
  return { machineId: "local", path: trimmed }
}

export const LOCAL_MACHINE = "local"

export function isLocalMachine(machineId?: string): boolean {
  return !machineId || machineId === LOCAL_MACHINE
}

export type RemoteMachine = {
  id: string
  name: string
  isLocal: boolean
  status: "online" | "offline"
  reachable: boolean
}

export type RemoteMachinesState = {
  machines: RemoteMachine[]
  loading: boolean
  error: string | null
  hubError: string | null
  lastGoodAtMs: number | null
}

export function useRemoteMachines(): RemoteMachinesState {
  const machines = useMachines()
  const _t = useT(NS)
  return React.useMemo(
    () => ({
      machines: machines.map((machine) => ({
        id: machine.id,
        name: machine.isSelf ? _t("chip.local") : machine.name,
        isLocal: machine.isSelf,
        status: machine.online ? "online" : "offline",
        reachable: machine.online,
      })),
      loading: false,
      error: null,
      hubError: null,
      lastGoodAtMs: null,
    }),
    [_t, machines]
  )
}

function normalizeWorkspacePath(path: string) {
  return path.replace(/\\/g, "/").replace(/\/+/g, "/").toLowerCase()
}

export function sameWorkspaceFolderId(left: string, right: string) {
  const a = parseWorkspaceLocation(left)
  const b = parseWorkspaceLocation(right)
  return (
    a.machineId === b.machineId &&
    normalizeWorkspacePath(a.path).replace(/\/$/, "") ===
      normalizeWorkspacePath(b.path).replace(/\/$/, "")
  )
}
