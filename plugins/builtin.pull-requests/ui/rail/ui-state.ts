// 左轨「审查」面板的「…」视图存在后端界面状态 builtin.rail-review / view（L73），跟着用户走。
// 以前在本机 localStorage（vtl.v3.reviews.view），连上后端时原样迁一次。

import { definedEntries, parseLegacyJson, type UiStateBinding } from "@vantaloom/plugin-sdk/plugins/settings/contract"

export const REVIEW_VIEW_KEY = "view"
const LEGACY_VIEW = "vtl.v3.reviews.view"

export const REVIEW_UI_STATE: UiStateBinding = {
  namespace: "builtin.rail-review",
  legacy: {
    keys: [LEGACY_VIEW],
    read: (get) => definedEntries({ [REVIEW_VIEW_KEY]: parseLegacyJson(get(LEGACY_VIEW)) }),
  },
}
