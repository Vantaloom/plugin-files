import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import type { GitFileStatus, GitOperation } from "../modules/git-repos/api"
import { NS } from "./i18n"

export const GIT_STATUS_LETTER: Record<GitFileStatus, { letter: string; label: string }> = {
  added: {
    letter: "A",
    get label() {
      return t(NS, "status.added")
    },
  },
  modified: {
    letter: "M",
    get label() {
      return t(NS, "status.modified")
    },
  },
  deleted: {
    letter: "D",
    get label() {
      return t(NS, "status.deleted")
    },
  },
  renamed: {
    letter: "R",
    get label() {
      return t(NS, "status.renamed")
    },
  },
}

export const GIT_OPERATION_LABEL: Record<GitOperation["kind"], string> = {
  get merge() {
    return t(NS, "op.merge")
  },
  get rebase() {
    return t(NS, "op.rebase")
  },
  get "cherry-pick"() {
    return t(NS, "op.cherryPick")
  },
  get revert() {
    return t(NS, "op.revert")
  },
}
