// 拉取请求插件（builtin.tab-pull-requests）给别的插件用的公开面：
//   · PrDocument——拉取请求的「文档」（标题块 → 子页条 → 说明 / 讨论 / 问题 / 提交），「拉取请求」标签与左轨「审查」的信息页共用；
//   · PrSidePanel——审查页右边那一栏（问题、审查、审查人、检查、自动修复、自动放行、负责人、标签）。

export { PrDocument, type PrDocumentHandle, PrOverview } from "./pr-document"
export { PrSidePanel } from "./pr-side"
