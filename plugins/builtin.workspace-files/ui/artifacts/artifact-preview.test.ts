import assert from "node:assert/strict"
import test from "node:test"
import { isVideo, previewPath } from "./artifact-preview"

test("HTML 快照以交付类型或 MIME 选预览器，标题可没有后缀", () => {
  assert.equal(previewPath({ kind: "html", name: "海滨骑行 | HTML 动画" }), "海滨骑行 | HTML 动画.html")
  assert.equal(previewPath({ kind: "file", name: "报告 v2.0", mimeType: "text/html; charset=utf-8" }), "报告 v2.0.html")
  assert.equal(previewPath({ kind: "html", name: "page.HTM" }), "page.HTM")
  assert.equal(previewPath({ kind: "text", name: "HTML 示例" }), "HTML 示例")
})

test("通用文件的 video MIME 也能打开视频，普通附件保留文件信息", () => {
  assert.equal(isVideo({ kind: "file", name: "录屏", mimeType: "video/mp4" }), true)
  assert.equal(isVideo({ kind: "video", name: "录屏" }), true)
  assert.equal(isVideo({ kind: "file", name: "report.pdf", mimeType: "application/pdf" }), false)
})
