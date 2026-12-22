export const NS = "git-repos"

export const MESSAGES = {
  zh: {
    "plugin.name": "Git",
    "plugin.summary": "找仓库，看改动、提交和分支",
    "status.added": "新加的文件",
    "status.modified": "改了",
    "status.deleted": "删掉了",
    "status.renamed": "改了名",
    "op.merge": "合并",
    "op.rebase": "变基",
    "op.cherryPick": "拣选提交",
    "op.revert": "撤销提交",
    "error.disconnected": "后端未连接，无法扫描 Git 仓库",
    "error.scanFailed": "扫描 Git 仓库失败",
    "error.loadCommits": "加载 Git 提交历史失败：{message}",
  },
  en: {
    "plugin.name": "Git",
    "plugin.summary": "Repositories, changes, history and branches",
    "status.added": "Added",
    "status.modified": "Modified",
    "status.deleted": "Deleted",
    "status.renamed": "Renamed",
    "op.merge": "Merge",
    "op.rebase": "Rebase",
    "op.cherryPick": "Cherry-pick",
    "op.revert": "Revert",
    "error.disconnected": "Backend is disconnected; Git repository scan unavailable",
    "error.scanFailed": "Failed to scan Git repositories",
    "error.loadCommits": "Failed to load Git commit history: {message}",
  },
} as const
