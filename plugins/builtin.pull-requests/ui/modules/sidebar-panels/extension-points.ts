// 左轨「审查」（builtin.rail-review）对插件开放的扩展点。
//
// id 一律从这里引用——拼错的 id 不会报编译错误，只会让那个扩展静默失效。

/** 缝：审查面板整块。 */
export const REVIEW_PANEL_SEAM = "sidebar.panel.review"
