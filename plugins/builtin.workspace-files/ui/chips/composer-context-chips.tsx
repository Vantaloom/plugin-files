import * as React from "react"

import { useT } from "@vantaloom/plugin-sdk/shared/i18n"

import { HostSelectorChip } from "./host-selector-chip"
import { NS } from "./i18n"
import type { MachineOption, ResolvedHost } from "./chip-styles"
import { isLocalMachine, useRemoteMachines } from "./shims"
import { WorkspaceFoldersChip } from "./workspace-folders-chip"

export function ComposerContextChips({
  hostIds,
  ownerHostId,
  folders,
  projectFolders,
  onAddFolder,
  onHostsChange,
  onOwnerHostChange,
  onFoldersChange,
}: {
  hostIds: string[]
  ownerHostId?: string
  folders: string[]
  projectFolders?: string[]
  onAddFolder?: () => void
  onHostsChange?: (hosts: string[]) => void
  onOwnerHostChange?: (hostId: string) => void
  onFoldersChange?: (folders: string[]) => void
}) {
  const _t = useT(NS)
  const {
    machines,
    error: machinesError,
    hubError,
    lastGoodAtMs,
  } = useRemoteMachines()

  const resolveHost = React.useCallback(
    (hostId?: string): ResolvedHost => {
      if (isLocalMachine(hostId)) {
        return { id: "local", name: _t("chip.local"), isLocal: true, online: true }
      }
      if (hostId?.startsWith("ftp:")) {
        const mountRef = hostId.slice("ftp:".length)
        return {
          id: hostId,
          name: `${mountRef}${_t("chip.externalMount")}`,
          isLocal: false,
        }
      }
      const match = machines.find(
        (machine) => machine.id === hostId || machine.name === hostId
      )
      if (match) {
        return {
          id: match.id,
          name: match.isLocal ? _t("chip.local") : match.name,
          isLocal: match.isLocal,
          online: match.status === "online",
        }
      }
      return { id: hostId ?? "local", name: hostId ?? _t("chip.local"), isLocal: false }
    },
    [_t, machines]
  )

  const hasOwner = Boolean(ownerHostId)

  const hosts = React.useMemo(() => {
    const list: ResolvedHost[] = []
    const seen = new Set<string>()
    if (hasOwner) {
      const owner = resolveHost(ownerHostId)
      list.push(owner)
      seen.add(owner.id)
    }
    for (const id of hostIds) {
      const resolved = resolveHost(id)
      if (!seen.has(resolved.id)) {
        seen.add(resolved.id)
        list.push(resolved)
      }
    }
    return list
  }, [hasOwner, hostIds, ownerHostId, resolveHost])

  const ownerHost = hasOwner ? hosts[0] : undefined

  const machineOptions = React.useMemo<MachineOption[]>(() => {
    const list: MachineOption[] = []
    for (const machine of machines) {
      if (machine.isLocal) continue
      const online = machine.status === "online"
      list.push({
        id: machine.id,
        name: machine.name,
        isLocal: false,
        online,
        reachable: machine.reachable ?? online,
      })
    }
    list.unshift({
      id: "local",
      name: _t("chip.local"),
      isLocal: true,
      online: true,
      reachable: true,
    })
    return list
  }, [_t, machines])

  const accessibleOptions = React.useMemo<MachineOption[]>(() => {
    const ownerId = ownerHost?.id
    const known = new Set(machineOptions.map((option) => option.id))
    const list = machineOptions.filter((option) => option.id !== ownerId)
    for (const id of hostIds) {
      if (known.has(id) || id === ownerId) continue
      const resolved = resolveHost(id)
      if (resolved.id === ownerId || known.has(resolved.id)) continue
      known.add(id)
      list.push({
        id,
        name: resolved.name,
        isLocal: false,
        online: resolved.online ?? false,
        reachable: false,
      })
    }
    return list
  }, [hostIds, machineOptions, ownerHost?.id, resolveHost])

  return (
    <>
      <HostSelectorChip
        hostIds={hostIds}
        hosts={hosts}
        ownerHost={ownerHost}
        hasOwner={hasOwner}
        machineOptions={machineOptions}
        accessibleOptions={accessibleOptions}
        machinesError={machinesError}
        hubError={hubError}
        lastGoodAtMs={lastGoodAtMs}
        onHostsChange={onHostsChange}
        onOwnerHostChange={onOwnerHostChange}
      />

      <WorkspaceFoldersChip
        folders={folders}
        projectFolders={projectFolders}
        hosts={hosts}
        ownerHostId={ownerHostId}
        resolveHost={resolveHost}
        onAddFolder={onAddFolder}
        onFoldersChange={onFoldersChange}
      />
    </>
  )
}
