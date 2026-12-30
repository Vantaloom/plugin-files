import * as React from "react"
import { FolderOpenIcon } from "lucide-react"
import { useWorkbench } from "@vantaloom/workbench-kernel"
import { ContextMenuItem } from "@vantaloom/ui/components/context-menu"
import { toast } from "@vantaloom/ui/components/sonner"
import type { ConversationFileMenuContext } from "@vantaloom/plugin-sdk/plugins/conversation/extension-points"
import { useMachines } from "@vantaloom/plugin-sdk/plugins/shell/api"
import { useT } from "@vantaloom/plugin-sdk/shared/i18n"
import { useMachineFiles } from "../../../builtin.machine-files/ui/modules/machine-files/api"
import { resolveRefTarget, revealInFileManager } from "./file-ref-open-core"
import { NS } from "./i18n"

export function FileManagerAction({ conversationId, path, machineId }: ConversationFileMenuContext) {
  const ctx = useWorkbench()
  const _t = useT(NS)
  const files = useMachineFiles()
  const target = resolveRefTarget(ctx, conversationId, path, machineId)
  const machine = useMachines().find((m) => (m.isSelf ? "local" : m.id) === target.cleanNode)
  const available = machine && (machine.isSelf || machine.online)
  const manager = React.useSyncExternalStore(
    (listener) => files.subscribe(listener),
    () => available ? files.fileManager(target.machine) : ""
  )
  if (!machine || !manager) return null
  return (
    <ContextMenuItem
      onSelect={() => {
        void revealInFileManager(ctx, conversationId, target).catch((err) => toast.error(String(err)))
      }}
    >
      <FolderOpenIcon />
      {_t("fileRef.openOnMachine", {
        manager: manager === "Explorer" ? _t("fileRef.explorer") : manager,
        machine: machine.name,
      })}
    </ContextMenuItem>
  )
}
