import * as React from "react"
import {
  ArrowDownToLineIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  FileTextIcon,
  FilmIcon,
  HardDriveIcon,
  HouseIcon,
  ImageIcon,
  LayoutGridIcon,
  MonitorIcon,
  MusicIcon,
} from "lucide-react"

import { cn } from "@vantaloom/ui/lib/utils"

import { formatModified, formatSize, type FsEntry, type FsPlace } from "../modules/machine-files/api"
import { FileTypeIcon, FolderTypeIcon } from "@vantaloom/plugin-sdk/shared/file-icons"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"

import { NS } from "./i18n"
import type { SortKey } from "./path-utils"

type PlaceIcon = React.ComponentType<{ className?: string; style?: React.CSSProperties }>

const PLACE_ICON: Record<Exclude<FsPlace["icon"], "folder">, { icon: PlaceIcon; color?: string }> = {
  home: { icon: HouseIcon, color: "#f59e0b" },
  desktop: { icon: MonitorIcon, color: "#0ea5e9" },
  downloads: { icon: ArrowDownToLineIcon, color: "#22c55e" },
  documents: { icon: FileTextIcon, color: "#3b82f6" },
  pictures: { icon: ImageIcon, color: "#06b6d4" },
  music: { icon: MusicIcon, color: "#ec4899" },
  videos: { icon: FilmIcon, color: "#a855f7" },
  drive: { icon: HardDriveIcon },
  apps: { icon: LayoutGridIcon, color: "#6366f1" },
}

export function PlaceGlyph({ place, className }: { place: Pick<FsPlace, "icon" | "label">; className?: string }) {
  if (place.icon === "folder") return <FolderTypeIcon name={place.label} className={className} />
  const spec = PLACE_ICON[place.icon] ?? PLACE_ICON.drive
  const Icon = spec.icon
  return (
    <Icon
      className={cn("shrink-0", !spec.color && "text-muted-foreground", className)}
      style={spec.color ? { color: spec.color } : undefined}
    />
  )
}

export function EntryGlyph({ entry, className }: { entry: FsEntry; className?: string }) {
  if (entry.kind === "drive") return <HardDriveIcon className={cn("shrink-0 text-muted-foreground", className)} />
  if (entry.kind === "folder") return <FolderTypeIcon name={entry.name} className={className} />
  return <FileTypeIcon name={entry.name} className={className} />
}

export function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string
  sortKey: SortKey
  sort: { key: SortKey; desc: boolean }
  onSort: (sort: { key: SortKey; desc: boolean }) => void
  className?: string
}) {
  const active = sort.key === sortKey
  const Chevron = sort.desc ? ChevronDownIcon : ChevronUpIcon
  return (
    <button
      type="button"
      aria-sort={active ? (sort.desc ? "descending" : "ascending") : undefined}
      onClick={() => onSort({ key: sortKey, desc: active ? !sort.desc : false })}
      className={cn(
        "flex shrink-0 items-center gap-1 px-3 hover:text-foreground",
        active && "text-foreground/85",
        className
      )}
    >
      <span className="truncate">{label}</span>
      {active ? <Chevron aria-hidden className="size-3 shrink-0" /> : null}
    </button>
  )
}

export interface ItemProps {
  entry: FsEntry
  selected: boolean
  renaming: boolean
  onSelect: (event: React.MouseEvent) => void
  onOpen: () => void
  onRename: (name: string) => void
  onCancelRename: () => void
}

function RenameInput({
  entry,
  onRename,
  onCancelRename,
  className,
}: Pick<ItemProps, "entry" | "onRename" | "onCancelRename"> & { className?: string }) {
  const _t = useT(NS)
  const [value, setValue] = React.useState(entry.name)
  const ref = React.useRef<HTMLInputElement>(null)
  const done = React.useRef(false)
  const commit = () => {
    if (done.current) return
    done.current = true
    onRename(value)
  }
  React.useEffect(() => {
    const input = ref.current
    if (!input) return
    input.focus()
    const dot = entry.kind === "file" ? entry.name.lastIndexOf(".") : -1
    input.setSelectionRange(0, dot > 0 ? dot : entry.name.length)
  }, [entry.kind, entry.name])
  return (
    <input
      ref={ref}
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onBlur={commit}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === "Enter") commit()
        else if (event.key === "Escape") {
          done.current = true
          onCancelRename()
        }
      }}
      spellCheck={false}
      aria-label={_t("rename.aria")}
      className={cn("min-w-0 rounded-md border border-ring/70 bg-background px-1.5 text-body text-foreground outline-none", className)}
    />
  )
}

const ROW_STATE = (selected: boolean) => (selected ? "bg-muted text-foreground" : "hover:bg-muted/50")

export function DetailRow({ entry, selected, renaming, onSelect, onOpen, onRename, onCancelRename }: ItemProps) {
  return (
    <div
      role="option"
      data-path={entry.path}
      aria-selected={selected}
      onClick={onSelect}
      onDoubleClick={onOpen}
      className={cn("flex h-8 cursor-default items-center rounded-lg text-body select-none", ROW_STATE(selected))}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2.5 pr-3 pl-3">
        <EntryGlyph entry={entry} className="size-4" />
        {renaming ? (
          <RenameInput entry={entry} onRename={onRename} onCancelRename={onCancelRename} className="h-6 flex-1" />
        ) : (
          <span className="truncate text-foreground">{entry.name}</span>
        )}
      </span>
      <span className="w-36 shrink-0 truncate px-3 text-muted-foreground tabular-nums">{formatModified(entry.modified)}</span>
      <span className="hidden w-40 shrink-0 truncate px-3 text-muted-foreground @xl:block">{entry.type}</span>
      <span className="w-20 shrink-0 truncate px-3 text-right text-muted-foreground tabular-nums">{formatSize(entry.size)}</span>
    </div>
  )
}

export function IconTile({ entry, selected, renaming, onSelect, onOpen, onRename, onCancelRename }: ItemProps) {
  return (
    <div
      role="option"
      data-path={entry.path}
      aria-selected={selected}
      onClick={onSelect}
      onDoubleClick={onOpen}
      className={cn(
        "flex w-24 cursor-default flex-col items-center gap-1.5 rounded-xl px-1.5 pt-3 pb-2 text-center select-none",
        ROW_STATE(selected)
      )}
    >
      <EntryGlyph entry={entry} className="size-10" />
      {renaming ? (
        <RenameInput entry={entry} onRename={onRename} onCancelRename={onCancelRename} className="h-6 w-full text-center" />
      ) : (
        <span className="line-clamp-2 w-full text-label break-all text-foreground">{entry.name}</span>
      )}
    </div>
  )
}

export function PreviewPane({ entries }: { entries: readonly FsEntry[] }) {
  const _t = useT(NS)
  const entry = entries.length === 1 ? entries[0]! : null
  return (
    <aside aria-label={_t("pane.preview")} className="flex w-60 shrink-0 flex-col items-center border-l border-border px-4 pt-8 text-center">
      {entry ? (
        <>
          <EntryGlyph entry={entry} className="size-14" />
          <div className="mt-3 w-full text-body font-medium break-all text-foreground">{entry.name}</div>
          <dl className="mt-4 grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-left text-label">
            <dt className="text-muted-foreground">{_t("col.type")}</dt>
            <dd className="truncate text-foreground/85">{entry.type}</dd>
            {entry.modified !== undefined ? (
              <>
                <dt className="text-muted-foreground">{_t("col.modified")}</dt>
                <dd className="truncate text-foreground/85 tabular-nums">{formatModified(entry.modified)}</dd>
              </>
            ) : null}
            {entry.size !== undefined ? (
              <>
                <dt className="text-muted-foreground">{_t("col.size")}</dt>
                <dd className="truncate text-foreground/85 tabular-nums">{formatSize(entry.size)}</dd>
              </>
            ) : null}
          </dl>
        </>
      ) : entries.length > 1 ? (
        <span className="text-body text-muted-foreground">{_t("preview.selected", { count: entries.length })}</span>
      ) : null}
    </aside>
  )
}
