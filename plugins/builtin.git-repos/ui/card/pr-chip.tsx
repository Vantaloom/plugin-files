// 拉取请求的小胶囊（状态图标 + #编号）：点了在对话的标签页里开「拉取请求」标签。

import { cn } from "@vantaloom/ui/lib/utils"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"
import { useLocale, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"

import { PR_STATUS_LABEL, type PullRequest } from "../../../builtin.pull-requests/ui/modules/pull-requests/api"
import { PrStatusIcon } from "@vantaloom/plugin-sdk/shared/pr-status"

export function PrChip({ pull, onOpen, className }: { pull: PullRequest; onOpen: () => void; className?: string }) {
  const locale = useLocale()
  const tl = useTranslateLabel()
  const statusLabel = tl(PR_STATUS_LABEL[pull.status])
  const hintLabel =
    locale === "en"
      ? `#${pull.number} ${pull.title} (${statusLabel})`
      : `#${pull.number} ${pull.title}（${statusLabel}）`
  return (
    <Hint label={hintLabel} side="top">
      <button
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          onOpen()
        }}
        className={cn(
          "flex h-4.5 shrink-0 items-center gap-1 rounded-full border border-border px-1.5 font-mono text-caption text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40",
          className
        )}
      >
        <PrStatusIcon status={pull.status} className="size-3" />#{pull.number}
      </button>
    </Hint>
  )
}
