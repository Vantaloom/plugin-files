// 新标签页的「拉取请求」分区（原在 plugins/tabs/tab-views.tsx，随拉取请求标签搬过来，数据改从服务 pullRequests 取）。

import * as React from "react"

import { NewTabRow, NewTabSectionTitle, MoreToggle } from "@vantaloom/plugin-sdk/plugins/tabs/api"
import type { NewTabSectionContext } from "@vantaloom/plugin-sdk/plugins/tabs/extension-points"
import { type PullRequest, usePullRequestsValue } from "../modules/pull-requests/api"
import { PrStatusIcon } from "@vantaloom/plugin-sdk/shared/pr-status"
import { ChunkedRows } from "@vantaloom/plugin-sdk/shared/chunked-rows"
import { Reveal } from "@vantaloom/plugin-sdk/shared/reveal"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { NS } from "./i18n"

const SHOWN = 4

const selectList = (service: { list(): readonly PullRequest[] }) => service.list()

/** 列表里只写仓库名（owner 都一样）。 */
function repoName(repo: string) {
  return repo.slice(repo.lastIndexOf("/") + 1)
}

export function PullRequestsSection({ query, open }: NewTabSectionContext) {
  const _t = useT(NS)
  const [expanded, setExpanded] = React.useState(false)
  const all = usePullRequestsValue(selectList)
  const list = all.filter(
    (pr) => !query || `${pr.title} ${repoName(pr.repo)}#${pr.number}`.toLowerCase().includes(query)
  )
  if (!list.length) return null
  const head = query ? list : list.slice(0, SHOWN)
  const rest = query ? [] : list.slice(SHOWN)
  const row = (pr: PullRequest) => (
    <NewTabRow
      key={pr.number}
      className="flex-col items-stretch gap-0 py-1"
      onClick={() => open("pull-request", { key: String(pr.number), params: { number: pr.number } })}
    >
      <span className="truncate text-body leading-5.25 font-medium text-foreground">{pr.title}</span>
      <span className="flex h-5.25 items-center gap-1.5 text-label text-muted-foreground">
        <PrStatusIcon status={pr.status} />
        <span>
          {repoName(pr.repo)}#{pr.number}
        </span>
        <span className="text-muted-foreground/50">·</span>
        <span className="flex items-center gap-1 tabular-nums">
          <span className="text-success-ink">+{pr.additions}</span>
          <span className="text-destructive">−{pr.deletions}</span>
        </span>
      </span>
    </NewTabRow>
  )
  return (
    <section>
      <NewTabSectionTitle>{_t("title")}</NewTabSectionTitle>
      <div className="flex flex-col">
        <ChunkedRows items={head} render={row} rowEstimate={50} />
        <Reveal open={expanded}>
          {/* 展开后几千个时按块渲染 */}
          <div className="flex flex-col"><ChunkedRows items={rest} render={row} rowEstimate={50} /></div>
        </Reveal>
      </div>
      <MoreToggle hidden={rest.length} open={expanded} onToggle={() => setExpanded((v) => !v)} />
    </section>
  )
}
