// 说明（「说明」子页里分析下面那一段，可以就地改，长的折起来、展开了能收起）与「讨论」子页（照 Devin 的讨论区：
// 方块头像 · 名字 时间 · 正文，悬停右上角一小条按钮；写评论平时只是一个输入框，点进去才出「取消」「评论」）。

import * as React from "react"
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  CircleXIcon,
  CopyIcon,
  GithubIcon,
  LinkIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PencilIcon,
} from "lucide-react"

import { BrandIcon } from "@vantaloom/ui/components/brand-icon"
import { Button } from "@vantaloom/ui/components/button"
import { CodeEditor, type CodeEditorHandle } from "@vantaloom/ui/components/code-editor"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@vantaloom/ui/components/dropdown-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import { copyTextToClipboard } from "@vantaloom/ui/lib/clipboard"
import { cn } from "@vantaloom/ui/lib/utils"

import { type PrComment, type PrReviewKind, type PullRequest, usePullRequests } from "../modules/pull-requests/api"
import { MENU_CONTENT_CLASS } from "@vantaloom/plugin-sdk/shared/menu"
import { TabHeaderButton } from "@vantaloom/plugin-sdk/shared/tab-header"

import { ago, PrMarkdown } from "./parts"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

const REVIEW_ICON: Record<PrReviewKind, React.ComponentType<{ className?: string }>> = {
  comment: MessageSquareIcon,
  approve: CircleCheckIcon,
  changes: CircleXIcon,
}

/** 说明超过这么多字或行就先折起来（参考 Devin 的「Read more」）。 */
const FOLD_CHARS = 420
const FOLD_LINES = 10

export function DescriptionSection({ pr }: { pr: PullRequest }) {
  const _t = useT(NS)
  const service = usePullRequests()
  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState(pr.body)
  const long = pr.body.length > FOLD_CHARS || pr.body.split("\n").length > FOLD_LINES
  const [expanded, setExpanded] = React.useState(false)
  return (
    <section>
      <div className="flex h-8 items-center">
        <h2 className="text-lead font-semibold text-foreground">{_t("section.description")}</h2>
        {editing ? null : (
          <button
            type="button"
            onClick={() => {
              setDraft(pr.body)
              setEditing(true)
            }}
            className="vtl-press ml-auto flex h-6 items-center gap-1 rounded-md px-1.5 text-label text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5"
          >
            <PencilIcon />
            {_t("desc.edit")}</button>
        )}
      </div>
      {editing ? (
        <div
          className="mt-1 flex flex-col gap-1.5"
          onKeyDown={(event) => {
            if (event.key === "Escape") setEditing(false)
          }}
        >
          <CodeEditor
            value={draft}
            autoFocus
            onChange={setDraft}
            onSubmit={() => {
              service.updateBody(pr.number, draft)
              setEditing(false)
            }}
            language="markdown"
            minRows={5}
            maxRows={16}
            aria-label={_t("section.description")}
          />
          <div className="flex items-center justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              {_t("action.cancel")}</Button>
            <Button
              size="sm"
              onClick={() => {
                service.updateBody(pr.number, draft)
                setEditing(false)
              }}
            >
              {_t("action.save")}</Button>
          </div>
        </div>
      ) : pr.body.trim() ? (
        long && !expanded ? (
          <div className="relative mt-1">
            <div className="max-h-56 overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]">
              <PrMarkdown content={pr.body} />
            </div>
            <div className="mt-1 flex justify-center">
              <button
                type="button"
                onClick={() => setExpanded(true)}
                className="flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-label text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5"
              >
                {_t("action.expand")}<ChevronDownIcon />
              </button>
            </div>
          </div>
        ) : (
          <>
            <PrMarkdown content={pr.body} className="mt-1" />
            {long ? (
              <div className="mt-2 flex justify-center">
                <button
                  type="button"
                  onClick={() => setExpanded(false)}
                  className="flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-label text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 [&_svg]:size-3.5"
                >
                  {_t("action.collapse")}<ChevronUpIcon />
                </button>
              </div>
            ) : null}
          </>
        )
      ) : (
        <p className="mt-1 text-body text-muted-foreground">{_t("desc.empty")}</p>
      )}
    </section>
  )
}

/** 评论人的头像：圆角方块（照 Devin 的讨论区）。agent 用品牌标，人用名字的头一个字。 */
function CommentAvatar({ person }: { person: PrComment["author"] }) {
  if (person.kind === "agent") {
    return (
      <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-md bg-foreground text-background">
        <BrandIcon className="h-auto w-4" />
      </span>
    )
  }
  return (
    <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-label font-medium text-muted-foreground">
      {person.name.slice(0, 2).toUpperCase()}
    </span>
  )
}

/** 一条评论（照 Devin）：头像 → 名字 时间 → 正文；悬停时右上角一小条按钮（回复、「…」）。 */
function CommentItem({ pr, comment, onReply }: { pr: PullRequest; comment: PrComment; onReply: (comment: PrComment) => void }) {
  const _t = useT(NS)
  const Icon = REVIEW_ICON[comment.kind]
  const link = `${pr.url}#issuecomment-${comment.id}`
  return (
    <div className="group relative flex gap-3 py-3">
      <CommentAvatar person={comment.author} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2 pr-20">
          <span className="truncate text-body font-medium text-foreground">{comment.author.name}</span>
          {comment.kind !== "comment" ? (
            <span className={cn("flex shrink-0 items-center gap-1 self-center text-label", comment.kind === "approve" ? "text-success-ink" : "text-destructive")}>
              <Icon className="size-3.5" />
              {comment.kind === "approve" ? _t("review.approved") : _t("review.requestedChanges")}
            </span>
          ) : null}
          <span className="shrink-0 text-label text-muted-foreground">{ago(comment.minutesAgo)}</span>
        </div>
        {comment.body ? <PrMarkdown content={comment.body} className="mt-1" /> : null}
      </div>
      <div className="absolute top-2 right-0 hidden items-center gap-0.5 rounded-lg border border-border bg-background p-0.5 shadow-raised group-hover:flex has-[[aria-expanded=true]]:flex">
        <TabHeaderButton label={_t("comment.quoteReply")} className="size-7" onClick={() => onReply(comment)}>
          <MessageSquareIcon />
        </TabHeaderButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <TabHeaderButton label={_t("action.more")} className="size-7">
              <MoreHorizontalIcon />
            </TabHeaderButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={MENU_CONTENT_CLASS}>
            <DropdownMenuItem
              onSelect={() => void copyTextToClipboard(link).then((ok) => (ok ? toast(_t("copy.copiedLink")) : toast.error(_t("copy.failed"))))}
            >
              <LinkIcon />
              {_t("copy.link")}</DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => void copyTextToClipboard(comment.body).then((ok) => (ok ? toast(_t("copy.copiedComment")) : toast.error(_t("copy.failed"))))}
            >
              <CopyIcon />
              {_t("copy.comment")}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={!link}
              onSelect={() => {
                if (link && typeof window !== "undefined") {
                  window.open(link, "_blank", "noopener,noreferrer")
                }
              }}
            >
              <GithubIcon />
              <span className="flex-1">{_t("action.openOnGithub")}</span>
              <ArrowUpRightIcon className="text-muted-foreground" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
}

/** 写评论（照 Devin）：平时只是一个输入框；点进去（或里面有字）才在下面出「取消」「评论」。 */
function Composer({
  pr,
  draft,
  setDraft,
  editorRef,
}: {
  pr: PullRequest
  draft: string
  setDraft: (text: string) => void
  editorRef: React.RefObject<CodeEditorHandle | null>
}) {
  const _t = useT(NS)
  const service = usePullRequests()
  const [focused, setFocused] = React.useState(false)
  const boxRef = editorRef
  const open = focused || draft.length > 0
  const submit = () => {
    if (!draft.trim()) return
    service.review(pr.number, draft, "comment")
    setDraft("")
    boxRef.current?.blur()
  }
  return (
    <div
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false)
      }}
    >
      <div
        data-pr-composer
        onKeyDown={(event) => {
          if (event.key === "Escape" && !draft) boxRef.current?.blur()
        }}
      >
        <CodeEditor
          ref={boxRef}
          value={draft}
          onChange={setDraft}
          onSubmit={submit}
          language="markdown"
          minRows={4}
          maxRows={12}
          placeholder={_t("comment.placeholder")}
          aria-label={_t("comment.aria")}
        />
      </div>
      {open ? (
        <div className="mt-2 flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setDraft("")
              boxRef.current?.blur()
              setFocused(false)
            }}
          >
            {_t("action.cancel")}</Button>
          <Button size="sm" variant="outline" disabled={!draft.trim()} onClick={submit}>
            {_t("comment.submit")}</Button>
        </div>
      ) : null}
    </div>
  )
}

export function PrDiscussionView({ pr }: { pr: PullRequest }) {
  const _t = useT(NS)
  const [draft, setDraft] = React.useState("")
  const composerRef = React.useRef<CodeEditorHandle>(null)
  const reply = (comment: PrComment) => {
    const quoted = comment.body
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n")
    setDraft((current) => `${current ? `${current}\n\n` : ""}${quoted}\n\n`)
    window.setTimeout(() => composerRef.current?.focus("end"), 0)
  }
  return (
    <div className="flex flex-col gap-3">
      {pr.comments.length ? (
        <section className="flex flex-col">
          {pr.comments.map((comment) => (
            <CommentItem key={comment.id} pr={pr} comment={comment} onReply={reply} />
          ))}
        </section>
      ) : (
        <p className="py-3 text-body text-muted-foreground">{_t("comment.empty")}</p>
      )}
      <Composer pr={pr} draft={draft} setDraft={setDraft} editorRef={composerRef} />
    </div>
  )
}
