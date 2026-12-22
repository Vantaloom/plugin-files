// 版本下拉（文件标签表头）：触发处写这个版本的时间，点开列出这个文件的全部版本——左边图标（工作区 / 提交）、
// 名字（工作区 / 提交说明）、右边时间，选中的打勾（照 shared/menu.tsx 的规范，一项一行、不放副标题；提交号、
// 作者、完整时间在悬停提示里）。比较模式下文件名那里换成第二个同样的下拉。

import * as React from "react"
import { BotIcon, ChevronDownIcon, FilePenLineIcon, GitCommitHorizontalIcon, HistoryIcon, Loader2Icon } from "lucide-react"

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@vantaloom/ui/components/dropdown-menu"
import { cn } from "@vantaloom/ui/lib/utils"
import type { FileVersion } from "../modules/workspace-files/api"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { Menu, MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"

import { formatFullTime, formatVersionTime } from "./parts"
import { t, useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

function versionLabel(version: FileVersion): string {
  return version.kind === "working" ? t(NS, "version.workspace") : version.message
}

function versionTitle(version: FileVersion): string {
  const head =
    version.kind === "working"
      ? t(NS, "version.workspaceMsg", { message: version.message })
      : version.kind === "history"
        ? version.message
        : `${version.shortId ?? version.id} · ${version.message}`
  return [head, version.author, formatFullTime(version.at)].filter(Boolean).join("\n")
}

export function VersionMenu({
  versions,
  value,
  onChange,
  placeholder,
  disabledId,
  loading = false,
  loadingLabel,
  label,
  className,
}: {
  versions: readonly FileVersion[]
  /** 选中的版本 id（undefined = 还没选，触发处写 placeholder）。 */
  value: string | undefined
  onChange: (id: string) => void
  placeholder?: string
  /** 不能选的那一个（比较时另一边已经选了它）。 */
  disabledId?: string
  /** 版本历史是否仍在异步拉取中。 */
  loading?: boolean
  loadingLabel?: string
  /** 按钮的无障碍名字。 */
  label: string
  className?: string
}) {
  const _t = useT(NS)
  const [open, setOpen] = React.useState(false)
  const selected = versions.find((version) => version.id === value)
  // 看的不是最新的那个版本：触发处标蓝、换成「历史」图标，一眼看得出不是现在的样子。
  const old = selected !== undefined && selected.id !== versions[0]?.id
  const showLoadingLabel = loading && (!selected || versions.length <= 1)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Hint label={selected && !showLoadingLabel ? versionTitle(selected) : label} side="bottom" disabled={open || versions.length === 0 || showLoadingLabel}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={label}
            disabled={versions.length === 0 || showLoadingLabel}
            className={cn(
              "vtl-press flex h-7 min-w-20 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 text-label outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 disabled:pointer-events-none aria-expanded:bg-muted",
              old ? "text-info-ink" : selected ? "text-muted-foreground" : "text-muted-foreground/80",
              className
            )}
          >
            {showLoadingLabel ? (
              <>
                <Loader2Icon className="size-3 shrink-0 animate-spin text-muted-foreground/75" />
                <span className="truncate text-muted-foreground/80">{loadingLabel ?? _t("loading.versions")}</span>
              </>
            ) : (
              <>
                {old ? <HistoryIcon className="size-3.5 shrink-0" /> : null}
                <span className="truncate tabular-nums">{selected ? formatVersionTime(selected.at) : (placeholder ?? _t("version.select"))}</span>
                <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
              </>
            )}
          </button>
        </DropdownMenuTrigger>
      </Hint>
      <DropdownMenuContent align="start" className={MENU_CONTENT_CLASS}>
        {versions.map((version) => (
          <Menu.ChoiceItem
            key={version.id}
            icon={version.kind === "working" ? FilePenLineIcon : version.kind === "history" ? BotIcon : GitCommitHorizontalIcon}
            label={versionLabel(version)}
            value={formatVersionTime(version.at)}
            title={versionTitle(version)}
            selected={version.id === value}
            disabled={version.id === disabledId}
            closeOnSelect
            onSelect={() => onChange(version.id)}
          />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
