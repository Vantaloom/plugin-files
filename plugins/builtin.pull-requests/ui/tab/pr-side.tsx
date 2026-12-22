// 审查页右边那一栏：一整块拉取请求的信息，**整栏不滚动就能看全**（2026-12-02 用户：信息密度要高、不要大块、行高别乱抬）。
//   问题（待处理 / 已修复 / 判为不是问题，三张可收起的矮卡，点一条到「说明」里它的文件卡）
//   → 一张「名字 — 值」的属性表，一项一行：审查 · 发起 · 审查人 · 检查（几项通过 + 一条细进度条）· 自动修复 · 自动放行 · 负责人 · 标签。
// 不写解释性的长句；状态直接用颜色和图标表示（修好了 = 任务名后面一个绿勾，自动放行没开 = 「关」）。

import * as React from "react"
import { CheckIcon, ChevronRightIcon, LoaderCircleIcon } from "lucide-react"

import { cn } from "@vantaloom/ui/lib/utils"
import { Hint } from "@vantaloom/plugin-sdk/shared/hint"

import { type PrBug, type PrPerson, type PullRequest, REVIEW_STATE_LABEL } from "../modules/pull-requests/api"

import { ago, PersonAvatar } from "./parts"
import { PrBugsView } from "./pr-bugs-commits"
import { CheckIcon as CheckStateIcon, checksSummary, formatSeconds } from "./pr-document"
import { useT, useTranslateLabel } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

/** 属性表的一行：左边灰色名字（定宽），右边值；一行 32px。 */
function Row({ label, children, title }: { label: string; children: React.ReactNode; title?: string }) {
  return (
    <Hint label={title} side="left">
      <div className="flex min-h-8 items-center gap-3 px-4 py-1">
        <span className="w-14 shrink-0 text-label text-muted-foreground">{label}</span>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-body text-foreground">{children}</div>
      </div>
    </Hint>
  )
}

function None({ children }: { children?: React.ReactNode }) {
  const _t = useT(NS)
  return <span className="text-muted-foreground">{children ?? _t("empty.none")}</span>
}

function People({ people }: { people: readonly PrPerson[] }) {
  if (!people.length) return <None />
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      {people.map((person) => (
        <span key={person.name} className="flex min-w-0 items-center gap-1.5">
          <PersonAvatar person={person} className="size-4" />
          <span className="truncate">{person.name}</span>
        </span>
      ))}
    </span>
  )
}

const REVIEW_TONE: Record<NonNullable<PullRequest["review"]>["state"], string> = {
  waiting: "text-warning-ink",
  reviewing: "text-info-ink",
  done: "text-success-ink",
}

export function PrSidePanel({
  pr,
  onJumpBug,
  onOpenConversation,
  conversationTitle,
}: {
  pr: PullRequest
  onJumpBug: (bug: PrBug) => void
  /** 审查是从哪个会话发起的：点了回到那个会话。 */
  onOpenConversation: (conversationId: string) => void
  conversationTitle: (conversationId: string) => string
}) {
  const _t = useT(NS)
  const tl = useTranslateLabel()
  const [checksOpen, setChecksOpen] = React.useState(false)
  const review = pr.review
  const passed = pr.checks.filter((check) => check.state === "pass").length
  const failed = pr.checks.filter((check) => check.state === "fail").length
  const running = pr.checks.filter((check) => check.state === "running").length
  const summary = checksSummary(pr)
  return (
    <div className="flex flex-col pb-3">
      <div className="p-3">
        <PrBugsView pr={pr} onJump={onJumpBug} dense />
      </div>

      <div className="border-t border-border py-1.5">
        {review ? (
          <Row label={_t("side.review")} title={review.model ? _t("side.reviewWithModel", { model: review.model }) : undefined}>
            <span className={cn("flex shrink-0 items-center gap-1 font-medium", REVIEW_TONE[review.state])}>
              {review.state === "reviewing" ? <LoaderCircleIcon className="size-3.5 animate-spin" /> : null}
              {tl(REVIEW_STATE_LABEL[review.state])}
            </span>
            {review.verdict ? (
              <span className={cn("shrink-0", review.verdict === "approve" ? "text-success-ink" : "text-warning-ink")}>
                · {review.verdict === "approve" ? _t("side.recommendMerge") : _t("side.changesNeeded")}
              </span>
            ) : null}
            {review.model ? <span className="min-w-0 truncate text-label text-muted-foreground">{review.model}</span> : null}
          </Row>
        ) : null}
        {review ? (
          <Row label={_t("side.startReview")}>
            <span className="shrink-0 text-muted-foreground">{ago(review.requestedMinutesAgo)}</span>
            {review.fromConversationId ? (
              <Hint label={_t("side.openReviewSession")} side="top">
                <button
                  type="button"
                  onClick={() => onOpenConversation(review.fromConversationId!)}
                  className="min-w-0 truncate text-left text-foreground underline decoration-muted-foreground/50 decoration-dotted underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  {conversationTitle(review.fromConversationId)}
                </button>
              </Hint>
            ) : null}
          </Row>
        ) : null}
        <Row label={_t("side.reviewers")}>
          <People people={pr.reviewers} />
        </Row>
        <Row label={_t("side.checks")} title={summary.text}>
          {pr.checks.length ? (
            <button
              type="button"
              aria-expanded={checksOpen}
              onClick={() => setChecksOpen((value) => !value)}
              className="flex min-w-0 flex-1 items-center gap-2 outline-none"
            >
              <span className="shrink-0 tabular-nums">
                {passed}/{pr.checks.length}
              </span>
              <span className="flex h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-muted">
                <span className="bg-success" style={{ width: `${(passed / pr.checks.length) * 100}%` }} />
                <span className="bg-destructive" style={{ width: `${(failed / pr.checks.length) * 100}%` }} />
                <span className="animate-pulse bg-info" style={{ width: `${(running / pr.checks.length) * 100}%` }} />
              </span>
              <ChevronRightIcon className="vtl-disclosure size-3.5 shrink-0 text-muted-foreground" data-open={checksOpen} />
            </button>
          ) : (
            <None>{_t("side.notConfigured")}</None>
          )}
        </Row>
        {checksOpen ? (
          <div className="pr-4 pb-1 pl-[5.25rem]">
            {pr.checks.map((check) => (
              <div key={check.name} className="flex h-6 items-center gap-1.5 text-label">
                <CheckStateIcon state={check.state} />
                <span className="min-w-0 truncate text-foreground">{check.name}</span>
                <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
                  {check.state === "running" ? _t("status.running") : check.state === "fail" ? _t("status.failed") : ""}
                  {check.seconds !== undefined ? formatSeconds(check.seconds) : ""}
                </span>
              </div>
            ))}
          </div>
        ) : null}
        <Row label={_t("side.autoFix")} title={pr.autoFix ? (pr.autoFix.state === "done" ? _t("side.fixed") : _t("side.agentFixing")) : undefined}>
          {pr.autoFix ? (
            <>
              <span className="min-w-0 truncate">{pr.autoFix.title}</span>
              {pr.autoFix.state === "done" ? (
                <CheckIcon className="size-3.5 shrink-0 text-success-ink" aria-label={_t("side.fixed")} />
              ) : (
                <LoaderCircleIcon className="size-3.5 shrink-0 animate-spin text-info-ink" aria-label={_t("side.agentFixing")} />
              )}
            </>
          ) : (
            <None />
          )}
        </Row>
        <Row label={_t("side.autoApprove")}>
          <None>{_t("side.off")}</None>
        </Row>
        <Row label={_t("side.assignees")}>
          <People people={pr.assignees} />
        </Row>
        <Row label={_t("side.labels")}>
          {pr.labels.length ? (
            <span className="flex min-w-0 flex-wrap gap-1">
              {pr.labels.map((label) => (
                <span key={label} className="rounded-full border border-border px-1.5 text-label text-foreground">
                  {label}
                </span>
              ))}
            </span>
          ) : (
            <None />
          )}
        </Row>
      </div>
    </div>
  )
}
