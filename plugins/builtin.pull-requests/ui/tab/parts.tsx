// 拉取请求标签里几处共用的小件：头像、复制按钮、相对时间、行内代码、分析块、Markdown。

import * as React from "react"
import { CheckIcon, CopyIcon, SparklesIcon } from "lucide-react"

import { BrandIcon } from "@vantaloom/ui/components/brand-icon"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { cn } from "@vantaloom/ui/lib/utils"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"

import { AgentMarkdown } from "@vantaloom/plugin-sdk/plugins/conversation-flow/api"
import type { PrPerson } from "../modules/pull-requests/api"
import { formatAgo } from "@vantaloom/plugin-sdk/shared/time-ago"
import { t, useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

/** 「10 天前」「刚刚」。 */
export function ago(minutes: number): string {
  return minutes < 1 ? t(NS, "time.justNow") : t(NS, "time.ago", { time: formatAgo(minutes) })
}

/** 人或 agent 的头像（agent 用品牌标）。 */
export function PersonAvatar({ person, className }: { person: PrPerson; className?: string }) {
  if (person.kind === "agent") {
    return (
      <span
        aria-hidden
        className={cn("grid size-5 shrink-0 place-items-center rounded-full bg-foreground text-background", className)}
      >
        <BrandIcon className="h-auto w-3.5" />
      </span>
    )
  }
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded-full bg-muted text-caption font-medium text-foreground",
        className
      )}
    >
      {person.name.slice(0, 1)}
    </span>
  )
}

/** 小号复制按钮（分支名、提交号、路径旁边）：复制成功换成对勾一会儿。 */
export function CopyButton({ text, what, className }: { text: string; what: string; className?: string }) {
  const _t = useT(NS)
  const [copied, setCopied] = React.useState(false)
  return (
    <Hint label={copied ? _t("copy.copied") : _t("copy.actionWhat", { what })} side="top">
      <button
        type="button"
        aria-label={_t("copy.actionWhat", { what })}
        onClick={(event) => {
          event.stopPropagation()
          void copyTextToClipboard(text).then((ok) => {
            if (!ok) {
              toast.error(_t("copy.failed"))
              return
            }
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1200)
          })
        }}
        className={cn(
          "vtl-press grid size-5 shrink-0 place-items-center rounded-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5",
          className
        )}
      >
        {copied ? <CheckIcon className="text-success-ink" /> : <CopyIcon />}
      </button>
    </Hint>
  )
}

/** 一行文字里反引号括起来的当代码（标题、问题名用；正文用 Markdown）。 */
export function InlineCode({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g)
  return (
    <>
      {parts.map((part, index) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
          <code key={index} className="rounded-sm bg-muted px-1 font-mono">
            {part.slice(1, -1)}
          </code>
        ) : (
          <React.Fragment key={index}>{part}</React.Fragment>
        )
      )}
    </>
  )
}

/** 说明、评论（对话里的 Markdown，压密一档，见 pull-request.css）。 */
export function PrMarkdown({ content, muted, className }: { content: string; muted?: boolean; className?: string }) {
  return (
    <div className={cn("vtl-pr-md select-text", muted && "vtl-pr-muted", className)}>
      <AgentMarkdown content={content} />
    </div>
  )
}

/** agent 对整个改动的分析：左边一道竖线，整段灰一档。 */
export function AnalysisBlock({ content }: { content: string }) {
  const _t = useT(NS)
  return (
    <section className="border-l-2 border-vivid-violet/40 pl-4">
      <div className="mb-1.5 flex items-center gap-1.5 text-body font-medium text-foreground">
        <SparklesIcon className="size-3.5 text-vivid-violet" />
        {_t("analysis.title")}</div>
      <PrMarkdown content={content} muted />
    </section>
  )
}
