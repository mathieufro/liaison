// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A WHOLE-COMPANY CLOSURE SAID TO set_away. `kernel:set_away` is one person's days off
// (kernel.away_ranges); the company's days off are the projects app's own rows
// (app_projects.days_off, `projects:days_off_set`). set_away is hot and takes the same date forms,
// so a call says whose days they are (`wholeCompany`), and a closure is never written as someone's
// leave. This answers such a call, before any gate and without writing:
//   - the projects app is off: nothing was recorded, the record is not available here;
//   - the caller lacks the company days-off tool's scope: the one missing-access refusal
//     (missing-access.ts), so the agent can offer to request it;
//   - the tool's feature is off: the feature's own answer;
//   - otherwise: the company tool is loaded for the next step and named, with the same date forms.

import { checkToolScopes } from "~/modules/agent/scopes/required-scopes"
import { loadToolsForNextStep } from "~/modules/agent/tools/tool-search"
import { toolRegistry } from "~/modules/apps/app-registries"
import { isAppActiveForOrgAsync, isFeatureOffForTool } from "~/modules/apps/org-apps"
import { featureOffAnswer } from "~/modules/apps/org-features"
import { missingAccessError } from "~/modules/permissions/missing-access"

/** The company days-off record, as the model calls it. */
export const COMPANY_DAYS_OFF_TOOL = "projects__days_off_set"

const NOTHING_RECORDED =
  "Nothing was recorded: set_away holds one person's days off, not a company closure."

export async function companyClosureAnswer(ctx: {
  orgId: string
  userId: string
  scopes: readonly string[]
}): Promise<Record<string, unknown>> {
  const def = toolRegistry.get([ctx.orgId, "projects", "days_off_set"]) as
    | {
        appName: string
        name: string
        feature?: string
        featureApp?: string
        requiredScopes?: readonly string[]
      }
    | undefined
  if (!def || !(await isAppActiveForOrgAsync(ctx.orgId, "projects"))) {
    return {
      ok: false,
      code: "company_days_off_unavailable",
      message: `${NOTHING_RECORDED} Company days off are kept by the Projects app, which is off in this organization; an administrator can turn it on.`,
    }
  }
  const { missing } = checkToolScopes(def, [...ctx.scopes])
  if (missing.length > 0) {
    return {
      error: missingAccessError({
        scopes: missing,
        lead: `${NOTHING_RECORDED} Company days off (${COMPANY_DAYS_OFF_TOOL}) need ${missing.join(" and ")}, which you do not hold.`,
      }),
    }
  }
  if (isFeatureOffForTool(ctx.orgId, def)) {
    return { ok: false, ...featureOffAnswer(ctx.orgId, def) }
  }
  const loaded = await loadToolsForNextStep(
    { orgId: ctx.orgId, userId: ctx.userId, scopes: [...ctx.scopes] },
    [COMPANY_DAYS_OFF_TOOL],
  )
  return {
    ok: false,
    code: "company_closure",
    useTool: COMPANY_DAYS_OFF_TOOL,
    message: `${NOTHING_RECORDED} Record it with ${COMPANY_DAYS_OFF_TOOL}: the same on, from and to, or week, and an optional label.${loaded ? ` ${loaded}` : ""}`,
  }
}
