export const NS = "pull-requests"

export const MESSAGES = {
  zh: {
    "plugin.name": "拉取请求",
    "plugin.summary": "拉取请求的标签页和审查列表",
    "status.open": "已开启",
    "status.draft": "草稿",
    "status.merged": "已合并",
    "status.closed": "已关闭",
    "review.pending": "待审查",
    "review.reviewing": "审查中",
    "review.done": "审完了",
    "merge.squash": "压缩合并",
    "merge.merge": "创建合并提交",
    "merge.rebase": "变基合并",
    "error.unimplementedWrite": "拉取请求变更操作尚未接入（M17）",
  },
  en: {
    "plugin.name": "Pull requests",
    "plugin.summary": "Pull request tabs and the review list",
    "status.open": "Open",
    "status.draft": "Draft",
    "status.merged": "Merged",
    "status.closed": "Closed",
    "review.pending": "Pending review",
    "review.reviewing": "Reviewing",
    "review.done": "Reviewed",
    "merge.squash": "Squash and merge",
    "merge.merge": "Create a merge commit",
    "merge.rebase": "Rebase and merge",
    "error.unimplementedWrite": "Pull request write operations are not yet connected (M17)",
  },
} as const
