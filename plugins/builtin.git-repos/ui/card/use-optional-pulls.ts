import * as React from "react"

import { useManagedPlugins, useWorkbench } from "@vantaloom/workbench-kernel"

import { PULL_REQUESTS_SERVICE, type PullRequest, type PullRequestsService } from "../../../builtin.pull-requests/ui/modules/pull-requests/api"

const idle = () => () => {}

/** 全部拉取请求；拉取请求插件停用时没有这个服务，答 undefined。 */
export function useOptionalPulls(): readonly PullRequest[] | undefined {
  const ctx = useWorkbench()
  const plugins = useManagedPlugins()
  const service = React.useMemo(() => ctx.get(PULL_REQUESTS_SERVICE) as PullRequestsService | undefined, [ctx, plugins])
  const get = () => service?.list()
  return React.useSyncExternalStore(service?.subscribe ?? idle, get, get)
}
