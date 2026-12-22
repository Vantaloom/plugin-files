// 「改动」标签与差异标签（builtin.tab-changes）的显示偏好存在后端界面状态 builtin.tab-changes（L73），跟着用户走：
//   · changesDiffView / changesIgnoreWhitespace / changesWrap：「改动」标签的行内 / 并排、忽略空白、长行换行；
//   · diffTabView / diffTabWrap：单个差异标签的行内 / 并排、长行换行。
// 以前在本机 localStorage（"split" / "1" 这种字符串），连上后端时迁一次。纯模块。

import { definedEntries, type UiStateBinding } from "@vantaloom/plugin-sdk/plugins/settings/contract"

import type { DiffTabViewerView } from "./diff/diff-types"

export const CHANGES_DIFF_VIEW_KEY = "changesDiffView"
export const CHANGES_IGNORE_WHITESPACE_KEY = "changesIgnoreWhitespace"
export const CHANGES_WRAP_KEY = "changesWrap"
export const DIFF_TAB_VIEW_KEY = "diffTabView"
export const DIFF_TAB_WRAP_KEY = "diffTabWrap"

const LEGACY = {
  changesDiffView: "vtl.v3.changes.diff-view",
  changesIgnoreWhitespace: "vtl.v3.changes.ignore-whitespace",
  changesWrap: "vtl.v3.changes.wrap",
  diffTabView: "vtl.v3.diff-tab.view",
  diffTabWrap: "vtl.v3.diff-tab.wrap",
} as const

export function decodeDiffView(raw: unknown): DiffTabViewerView {
  return raw === "split" ? "split" : "unified"
}

export function decodeFlag(raw: unknown): boolean {
  return raw === true
}

const legacyView = (raw: string | null): DiffTabViewerView | undefined => (raw === null ? undefined : decodeDiffView(raw))
const legacyFlag = (raw: string | null): boolean | undefined => (raw === null ? undefined : raw === "1")

export const TAB_CHANGES_UI_STATE: UiStateBinding = {
  namespace: "builtin.tab-changes",
  legacy: {
    keys: Object.values(LEGACY),
    read: (get) =>
      definedEntries({
        [CHANGES_DIFF_VIEW_KEY]: legacyView(get(LEGACY.changesDiffView)),
        [CHANGES_IGNORE_WHITESPACE_KEY]: legacyFlag(get(LEGACY.changesIgnoreWhitespace)),
        [CHANGES_WRAP_KEY]: legacyFlag(get(LEGACY.changesWrap)),
        [DIFF_TAB_VIEW_KEY]: legacyView(get(LEGACY.diffTabView)),
        [DIFF_TAB_WRAP_KEY]: legacyFlag(get(LEGACY.diffTabWrap)),
      }),
  },
}
