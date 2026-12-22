import * as React from "react"
import { FolderIcon, FolderPlusIcon, LayersIcon, MonitorIcon, XIcon } from "lucide-react"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { cn } from "@vantaloom/ui/lib/utils"
import { CONTEXT_CHIP_CLASS, useComposerMenu } from "@vantaloom/plugin-sdk/plugins/composer/api"
import { useFilePicker } from "@vantaloom/plugin-sdk/shared/file-picker"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { t, useT } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "./i18n"
import {
  CONTEXT_ICON_BUTTON_CLASS,
  CONTEXT_MENU_CONTENT_CLASS,
  CONTEXT_MENU_ITEM_CLASS,
  CONTEXT_SECTION_LABEL_CLASS,
  type ResolvedHost,
} from "./chip-styles"
import { parseWorkspaceLocation, sameWorkspaceFolderId } from "./shims"

function folderBasename(path: string) {
  const trimmed = path.replace(/[\\/]+$/, "")
  if (!trimmed && path.trim()) {
    return path.trim().startsWith("/") ? t(NS, "chip.rootDir") : path.trim()
  }
  const index = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"))
  return index >= 0 ? trimmed.slice(index + 1) : trimmed
}

export function WorkspaceFoldersChip({
  folders,
  projectFolders,
  hosts,
  ownerHostId,
  resolveHost,
  onAddFolder,
  onFoldersChange,
}: {
  folders: string[]
  projectFolders?: string[]
  hosts: ResolvedHost[]
  ownerHostId?: string
  resolveHost: (hostId?: string) => ResolvedHost
  onAddFolder?: () => void
  onFoldersChange?: (folders: string[]) => void
}) {
  const _t = useT(NS)
  const folderMenu = useComposerMenu()
  const picker = useFilePicker()

  const addFolders = React.useCallback(async () => {
    if (!picker || !onFoldersChange) return
    const result = await picker.open({
      mode: "folder",
      multiple: true,
      title: _t("folder.add"),
      machine: ownerHostId,
    })
    if (!result) return
    const added = result.paths
      .map((path) => `machine://${result.machine}/${path.replace(/\\/g, "/")}`)
      .filter((folder) => !folders.some((item) => sameWorkspaceFolderId(item, folder)))
    if (added.length) onFoldersChange([...folders, ...added])
  }, [_t, folders, onFoldersChange, ownerHostId, picker])

  const parsedFolders = React.useMemo(
    () =>
      folders.map((folder) => {
        const { machineId, path } = parseWorkspaceLocation(folder)
        return { raw: folder, host: resolveHost(machineId), path }
      }),
    [folders, resolveHost]
  )

  const folderGroups = React.useMemo(() => {
    const map = new Map<
      string,
      { host: ResolvedHost; folders: Array<{ raw: string; path: string }> }
    >()
    for (const host of hosts) {
      map.set(host.id, { host, folders: [] })
    }
    for (const entry of parsedFolders) {
      const group = map.get(entry.host.id) ?? {
        host: entry.host,
        folders: [],
      }
      if (entry.path) {
        group.folders.push({ raw: entry.raw, path: entry.path })
      }
      map.set(entry.host.id, group)
    }
    return [...map.values()]
  }, [hosts, parsedFolders])

  const firstFolderName = folderBasename(parsedFolders[0]?.path ?? "")
  const folderLabel =
    parsedFolders.length === 0
      ? _t("chip.selectFolder")
      : parsedFolders.length === 1
        ? firstFolderName
        : `${firstFolderName} +${parsedFolders.length - 1}`

  return (
    <>
      <DropdownMenu open={folderMenu.open} onOpenChange={folderMenu.onOpenChange}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={CONTEXT_CHIP_CLASS}
            aria-label={_t("folder.accessible")}
          >
            <FolderIcon />
            <span
              className={cn(
                "truncate",
                folders.length === 0 && "text-muted-foreground"
              )}
            >
              {folderLabel}
            </span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          sideOffset={6}
          className={cn(CONTEXT_MENU_CONTENT_CLASS, "max-w-80")}
          style={{ backgroundImage: "none", backdropFilter: "none" }}
        >
          {folderGroups.map((group, index) => (
            <React.Fragment key={group.host.id}>
              {index > 0 ? <DropdownMenuSeparator className="my-1" /> : null}
              <div
                className={cn(CONTEXT_SECTION_LABEL_CLASS, "flex items-center gap-1.5")}
              >
                <MonitorIcon className="size-3 shrink-0 stroke-[1.75]" />
                <span className="truncate">
                  {group.host.isLocal
                    ? _t("host.localNamed", { name: group.host.name })
                    : group.host.name}
                </span>
              </div>
              {group.folders.length === 0 ? (
                <div className="px-2.5 py-1 text-label text-muted-foreground/70">
                  {_t("folder.noneOnHost")}
                </div>
              ) : (
                group.folders.map((entry) => {
                  const projectLevel = (projectFolders ?? []).some((folder) =>
                    sameWorkspaceFolderId(folder, entry.raw)
                  )
                  return (
                    <Hint
                      key={entry.raw}
                      label={
                        projectLevel
                          ? _t("folder.projectNamed", { path: entry.path })
                          : entry.path
                      }
                      side="right"
                      sideOffset={8}
                    >
                      <DropdownMenuItem
                        className={CONTEXT_MENU_ITEM_CLASS}
                        onSelect={(event) => event.preventDefault()}
                      >
                        {projectLevel ? (
                          <LayersIcon
                            className="size-3.5 shrink-0 stroke-[1.75] text-primary"
                            aria-label={_t("folder.projectLevel")}
                          />
                        ) : (
                          <FolderIcon className="size-3.5 shrink-0 stroke-[1.75] text-muted-foreground" />
                        )}
                        <span
                          dir="rtl"
                          className="min-w-0 flex-1 truncate text-left font-mono text-label"
                        >
                          {`\u202A${entry.path}\u202C`}
                        </span>
                        {onFoldersChange && !projectLevel ? (
                          <Hint label={_t("folder.remove")} side="top">
                            <button
                              type="button"
                              className="ml-auto flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/60 transition-colors hover:bg-muted hover:text-foreground"
                              aria-label={_t("folder.removeNamed", { path: entry.path })}
                              onClick={(event) => {
                                event.preventDefault()
                                event.stopPropagation()
                                onFoldersChange(
                                  folders.filter((folder) => folder !== entry.raw)
                                )
                              }}
                            >
                              <XIcon className="size-3 stroke-[2]" />
                            </button>
                          </Hint>
                        ) : null}
                      </DropdownMenuItem>
                    </Hint>
                  )
                })
              )}
            </React.Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>

      {onFoldersChange ? (
        picker ? (
          <Hint label={_t("folder.add")} side="top">
            <button
              type="button"
              className={CONTEXT_ICON_BUTTON_CLASS}
              aria-label={_t("folder.add")}
              onClick={() => void addFolders()}
            >
              <FolderPlusIcon />
            </button>
          </Hint>
        ) : null
      ) : onAddFolder ? (
        <Hint label={_t("folder.add")} side="top">
          <button
            type="button"
            className={CONTEXT_ICON_BUTTON_CLASS}
            aria-label={_t("folder.add")}
            onClick={onAddFolder}
          >
            <FolderPlusIcon />
          </button>
        </Hint>
      ) : null}
    </>
  )
}
