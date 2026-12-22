// file-viewer 给别的插件用的公开面（组件在 diff-block.tsx）：
//   · DiffBlock——逐行差异块，就是「改动」标签、文件「比较版本」用的那个（旧版差异查看器：长段没变的折叠、
//     向上 / 向下展开、行内 / 并排、换行、语法着色），高度跟着内容走。

export { DiffBlock, type DiffView } from "../../viewer/diff-block"

/** 不在工作区里的一份内容（会话产物的快照）按文件标签页同一套预览器画（L68）。 */
export { FilePreview } from "../../viewer/file-preview"
