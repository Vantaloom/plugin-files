// 「问题」与「提交」两个子页。
//   · 问题：agent 审查找到的，分「待处理 / 已修复 / 判为不是问题」三张可收起的卡；点一条跳到「改动」里它所在的文件卡。
//   · 提交：新的在前，第一个是当前头部（带边框，写着当前、agent 有没有分析过它）；提交号旁边能复制。

import * as React from "react"
import {
  ChevronRightIcon,
  CircleCheckIcon,
  CircleSlashIcon,
  SparklesIcon,
  TriangleAlertIcon,
} from "lucide-react"

import { cn } from "@vantaloom/ui/lib/utils"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"

import type { PrBug, PullRequest } from "../modules/pull-requests/api"

import { ago, CopyButton, InlineCode, PersonAvatar } from "./parts"
import { t, useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS, MESSAGES } from "./i18n"

const GROUPS: Array<{
  state: PrBug["state"]
  label: string
  empty: string
  Icon: React.ComponentType<{ className?: string }>
  iconClass: string
}> = [
  { state: "attention", label: MESSAGES.zh["bug.pending"], empty: MESSAGES.zh["bug.allHandled"], Icon: TriangleAlertIcon, iconClass: "text-warning-ink" },
  { state: "fixed", label: MESSAGES.zh["bug.fixed"], empty: MESSAGES.zh["bug.noneFixed"], Icon: CircleCheckIcon, iconClass: "text-success-ink" },
  { state: "invalid", label: MESSAGES.zh["bug.dismissed"], empty: MESSAGES.zh["bug.none"], Icon: CircleSlashIcon, iconClass: "text-muted-foreground" },
]

function fileName(path: string) {
  return path.slice(path.lastIndexOf("/") + 1)
}

function bugMeta(bug: PrBug): string {
  const where = `${fileName(bug.path)}:${bug.line}`
  if (bug.state === "fixed") return t(NS, "bug.fixedBy", { where, by: bug.by ?? "agent" })
  if (bug.state === "invalid") return t(NS, "bug.dismissedBy", { where, by: bug.by ?? t(NS, "actor.someone") })
  return where
}

export function PrBugsView({ pr, onJump, dense }: { pr: PullRequest; onJump: (bug: PrBug) => void; /** 窄的右栏用：头和行都矮一档。 */ dense?: boolean }) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  // 默认展开有内容的那几张。
  const [closed, setClosed] = React.useState<ReadonlySet<PrBug["state"]>>(
    () => new Set(GROUPS.filter((group) => !pr.bugs.some((bug) => bug.state === group.state)).map((group) => group.state))
  )
  return (
    <div className={cn("flex flex-col", dense ? "gap-1.5" : "gap-2")}>
      {GROUPS.map((group) => {
        const bugs = pr.bugs.filter((bug) => bug.state === group.state)
        const open = !closed.has(group.state)
        return (
          <section key={group.state} className="overflow-hidden rounded-lg border border-border">
            <button
              type="button"
              aria-expanded={open}
              onClick={() =>
                setClosed((current) => {
                  const next = new Set(current)
                  if (next.has(group.state)) next.delete(group.state)
                  else next.add(group.state)
                  return next
                })
              }
              className={cn(
                "flex w-full items-center gap-2 text-left text-body outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset",
                dense ? "h-8 px-2.5" : "h-9 px-3"
              )}
            >
              <group.Icon className={cn("size-4 shrink-0", group.iconClass)} />
              <span className="text-foreground">{tl(group.label)}</span>
              <span className="text-muted-foreground tabular-nums">{bugs.length}</span>
              <ChevronRightIcon className="vtl-disclosure ml-auto size-3.5 shrink-0 text-muted-foreground" data-open={open} />
            </button>
            {open ? (
              <div className="border-t border-border p-1">
                {bugs.length === 0 ? (
                  <div className="px-2 py-1.5 text-label text-muted-foreground">{tl(group.empty)}</div>
                ) : (
                  bugs.map((bug) => (
                    <Hint key={bug.id} label={_t("bug.viewInChanges")} side="top">
                      <button
                        type="button"
                        onClick={() => onJump(bug)}
                        className={cn(
                          "flex w-full items-start gap-2 rounded-md px-2 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/40",
                          dense ? "py-1" : "py-1.5"
                        )}
                      >
                        <TriangleAlertIcon
                          className={cn(
                            "mt-0.5 size-3.5 shrink-0",
                            bug.state === "attention" ? "text-warning-ink" : "text-muted-foreground"
                          )}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block text-body text-foreground">
                            <InlineCode text={bug.title} />
                          </span>
                          <span className={cn("block truncate text-muted-foreground", dense ? "text-caption" : "text-label")}>{bugMeta(bug)}</span>
                        </span>
                      </button>
                    </Hint>
                  ))
                )}
              </div>
            ) : null}
          </section>
        )
      })}
    </div>
  )
}

export function PrCommitsView({ pr }: { pr: PullRequest }) {
  const _t = useT(NS)
  return (
    <ol className="flex flex-col gap-0.5">
      {pr.commits.map((commit, index) => {
        const current = index === 0
        return (
          <li
            key={commit.sha}
            className={cn("rounded-lg px-3 py-2", current ? "border border-border" : "border border-transparent")}
          >
            {/* 第一行：说明 + 提交号（提交号和说明在同一行，不上下居中） */}
            <div className="flex min-w-0 items-center gap-3">
              <Hint label={commit.title} side="top">
                <div className="min-w-0 flex-1 truncate text-body text-foreground select-text">
                  {commit.title}
                </div>
              </Hint>
              <span className="flex shrink-0 items-center gap-0.5">
                <span className="font-mono text-label text-muted-foreground">{commit.sha}</span>
                <CopyButton text={commit.sha} what={_t("commit.hash")} />
              </span>
            </div>
            {/* 第二行：时间 · 作者，「当前」放在最后（不打乱上下几行时间的对齐） */}
            <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-label text-muted-foreground">
              <span className="shrink-0">{ago(commit.minutesAgo)}</span>
              <span aria-hidden>·</span>
              <PersonAvatar person={commit.author} className="size-4" />
              <span className="truncate">{commit.author.name}</span>
              {current ? (
                <>
                  <span aria-hidden>·</span>
                  <span className="shrink-0 text-success-ink">{_t("commit.current")}</span>
                </>
              ) : null}
              {current && pr.analysis ? (
                <Hint label={_t("commit.analyzedHint")} side="top">
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    <SparklesIcon className="size-3.5 text-vivid-violet" />
                    {_t("commit.analyzed")}</span>
                </Hint>
              ) : null}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
