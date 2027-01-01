import assert from "node:assert/strict"
import test from "node:test"

import { conversationFolders, foldersPatch } from "./conversation-folders"

const norm = (id?: string | null) => (!id?.trim() || id === "node-self" ? "local" : id.trim())

test("用户改过文件夹之后，智能体加的文件夹照样出现", () => {
  const before = { workspaceRoots: ["D:\\work"] }
  const edited = { ...before, ...foldersPatch(before, [...conversationFolders(before, norm), "machine://local/D:/docs"], norm) }
  assert.deepEqual(edited.workspaceRoots, ["D:\\work", "D:\\docs"])

  const byAgent = {
    workspaceRoots: [...edited.workspaceRoots!, "D:\\data"],
    remoteWorkspaces: [{ nodeId: "node-lab", path: "/srv/logs" }],
  }
  assert.deepEqual(conversationFolders(byAgent, norm), [
    "machine://local/D:/work",
    "machine://local/D:/docs",
    "machine://local/D:/data",
    "machine://node-lab//srv/logs",
  ])
})

test("移除一个文件夹不动其余的，远程文件夹的只读标记还在", () => {
  const conversation = {
    workspaceRoots: ["/srv/app"],
    remoteWorkspaces: [
      { nodeId: "node-lab", path: "/srv/ref", label: "ref", readOnly: true },
      { nodeId: "node-lab", path: "/srv/old" },
    ],
  }
  const [app, ref] = conversationFolders(conversation, norm)
  assert.deepEqual(foldersPatch(conversation, [app!, ref!], norm), {
    workspaceRoots: ["/srv/app"],
    remoteWorkspaces: [{ nodeId: "node-lab", path: "/srv/ref", label: "ref", readOnly: true }],
  })
})

test("会话在别的机器上时，文件夹记在那台机器名下", () => {
  const conversation = { machine: "node-lab", workspaceRoots: ["/srv/app"] }
  const folders = conversationFolders(conversation, norm)
  assert.deepEqual(folders, ["machine://node-lab//srv/app"])
  assert.deepEqual(foldersPatch(conversation, [...folders, "machine://node-lab//srv/new"], norm)?.workspaceRoots, [
    "/srv/app",
    "/srv/new",
  ])
})

test("从控制端保存时，同一路径按会话宿主、控制端和第三台机器分别处理", () => {
  const machine = "1".repeat(32)
  const folders = [`machine://${machine}//srv/app`, "machine://local//srv/app", "machine://node-third//srv/app"]
  assert.equal(foldersPatch({ machine }, folders, norm), null)
  assert.deepEqual(foldersPatch({ machine }, folders, norm, "node-self"), {
    workspaceRoots: ["/srv/app", "machine://node-self//srv/app", "machine://node-third//srv/app"],
  })
  assert.deepEqual(foldersPatch({ machine }, [`machine://${machine}/D:/work`], norm), {
    workspaceRoots: ["D:\\work"],
  })
})
