import { toast } from "@vantaloom/ui/components/sonner"
import { type Context, Service } from "@vantaloom/workbench-kernel"

import { t } from "@vantaloom/plugin-sdk/shared/i18n"

import {
  type PrMergeMethod,
  type PrReviewKind,
  PULL_REQUESTS_SERVICE,
  type PullRequest,
  type PullRequestsService,
} from "../modules/pull-requests/api"
import { NS } from "./i18n"

const EMPTY_PRS: readonly PullRequest[] = Object.freeze([])
const UNIMPLEMENTED_MSG = "PullRequestsService write operations are not yet connected (M17)"

function failUnimplementedWrite(): never {
  const translated = t(NS, "error.unimplementedWrite")
  toast.error(translated === "error.unimplementedWrite" ? UNIMPLEMENTED_MSG : translated)
  throw new Error(UNIMPLEMENTED_MSG)
}

export class UnimplementedPullRequestsService extends Service implements PullRequestsService {
  static provide = PULL_REQUESTS_SERVICE

  constructor(ctx: Context) {
    super(ctx, PULL_REQUESTS_SERVICE)
  }

  subscribe = (_listener: () => void): (() => void) => () => {}
  list = (): readonly PullRequest[] => EMPTY_PRS
  get = (_number: number): PullRequest | undefined => undefined

  setViewed = (_number: number, _key: string, _viewed: boolean): void => {
    failUnimplementedWrite()
  }

  review = (_number: number, _body: string, _kind: PrReviewKind): void => {
    failUnimplementedWrite()
  }

  updateBody = (_number: number, _body: string): void => {
    failUnimplementedWrite()
  }

  merge = (_number: number, _method: PrMergeMethod): void => {
    failUnimplementedWrite()
  }

  markReady = (_number: number): void => {
    failUnimplementedWrite()
  }

  close = (_number: number): void => {
    failUnimplementedWrite()
  }

  reopen = (_number: number): void => {
    failUnimplementedWrite()
  }
}
