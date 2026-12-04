// SPDX-License-Identifier: FSL-1.1-ALv2
// Company days off: the one table the settings list and the agent tools write, read by capacity
// at once (no job). Company rows only: one person's days are away days in the kernel record,
// set through `kernel:set_away`, and carry no label or reason. Every date form is resolved here,
// in the org's zone, never by the model, and every answer states the dates with weekdays.
import {
  type EasterRule,
  dayLabel,
  expandDaysOff,
  isEasterRule,
  nextEasterRuleDay,
  resolveDayForm,
} from "@liaison/shared"
import { and, eq } from "drizzle-orm"
import type { RlsClient } from "~/db"
import { daysOff } from "~/db/schema/app_projects"
import { hasScope } from "~/modules/permissions/permissions"
import { scheduleCapacityLines } from "./home-lines"
import { ProjectsServiceError } from "./statuses"
import { orgTimezone } from "./time-plan"
import { todayIn } from "./took"

type Tx = RlsClient

const LABEL_MAX = 60

export interface DaysOffInput {
  on?: string
  from?: string
  to?: string
  week?: number
  weekYear?: number
  label?: string | null
  yearly?: boolean
  /** A yearly day that moves with Easter, computed per year; given instead of a date form. */
  rule?: EasterRule
}

export interface DayOffView {
  id: string
  from: string
  to: string
  days: string[]
  yearly: boolean
  /** An Easter-relative yearly day: `from`/`to` are its next occurrence. Null for dated rows. */
  rule: EasterRule | null
  label: string | null
  fromCalendar: boolean
  /** "calendar" on a day read from the shared calendar (the settings list marks it); else null. */
  source: "calendar" | null
}

function said(from: string, to: string): string[] {
  const out: string[] = []
  for (const d of expandDaysOff([{ startsOn: from, endsOn: to }], from, to)) out.push(dayLabel(d))
  return out
}

/** The day a rule row next falls on, on or after `today` and never before its first day. */
function ruleDay(row: typeof daysOff.$inferSelect, today: string | undefined): string {
  if (!row.recursRule || !today || today <= row.startsOn) return row.startsOn
  return nextEasterRuleDay(row.recursRule, today)
}

function view(row: typeof daysOff.$inferSelect, today?: string): DayOffView {
  const from = row.recursRule ? ruleDay(row, today) : row.startsOn
  const to = row.recursRule ? from : row.endsOn
  return {
    id: row.id,
    from,
    to,
    days: said(from, to),
    yearly: row.recursYearly,
    rule: row.recursRule ?? null,
    // A day read from the shared calendar keeps its event title out of what is read back: that
    // title may come from someone outside the org, and this read carries no outside text.
    label: row.sourceEventId === null ? row.label : null,
    fromCalendar: row.sourceEventId !== null,
    source: row.sourceEventId !== null ? "calendar" : null,
  }
}

async function today(tx: Tx, orgId: string, now?: Date): Promise<string> {
  return todayIn(await orgTimezone(tx, orgId), now)
}

export const DAYS_OFF_SCOPE = "projects:settings:admin"

function requireSettingsAdmin(scopes: readonly string[]): void {
  if (!hasScope(DAYS_OFF_SCOPE, [...scopes])) {
    throw new ProjectsServiceError(
      403,
      "not_allowed",
      "Company days off need projects:settings:admin. Nothing was changed. One person's own days go through kernel set_away.",
    )
  }
}

export async function setDaysOff(args: {
  tx: Tx
  orgId: string
  actorId: string
  scopes: readonly string[]
  via: "settings" | "agent"
  input: DaysOffInput
  now?: Date
}): Promise<{
  id: string
  resolved: { from: string; to: string; days: string[] }
  yearly: boolean
  created: boolean
  message: string
}> {
  const { tx, orgId, input } = args
  requireSettingsAdmin(args.scopes)
  if (input.rule !== undefined) return setRuleDayOff(args)
  const yearly = input.yearly === true
  const form = resolveDayForm(
    {
      ...(input.on !== undefined ? { on: input.on } : {}),
      ...(input.from !== undefined ? { from: input.from } : {}),
      ...(input.to !== undefined ? { to: input.to } : {}),
      ...(input.week !== undefined ? { week: input.week } : {}),
      ...(input.weekYear !== undefined ? { weekYear: input.weekYear } : {}),
      yearly,
    },
    await today(tx, orgId, args.now),
    null,
  )
  if (!form.ok) {
    throw new ProjectsServiceError(422, form.code, `${form.message} Nothing was recorded.`)
  }
  const label = input.label?.trim() ? input.label.trim().slice(0, LABEL_MAX) : null
  if (yearly && form.days.length > 32) {
    throw new ProjectsServiceError(
      422,
      "bad_dates",
      "A yearly day off spans at most 32 days. Nothing was recorded.",
    )
  }
  const key = and(
    eq(daysOff.orgId, orgId),
    eq(daysOff.startsOn, form.from),
    eq(daysOff.endsOn, form.to),
    eq(daysOff.recursYearly, yearly),
  )
  const [existing] = await tx.select().from(daysOff).where(key).limit(1)
  if (existing?.recursRule) {
    throw new ProjectsServiceError(
      409,
      "bad_dates",
      `${form.days[0]} is already the next ${RULE_NAMES[existing.recursRule]}, a yearly day off that moves with Easter. Nothing was recorded.`,
    )
  }
  let id: string
  let created = false
  if (existing) {
    id = existing.id
    if (label !== null && label !== existing.label) {
      await tx.update(daysOff).set({ label, updatedAt: new Date() }).where(eq(daysOff.id, id))
    }
  } else {
    const [row] = await tx
      .insert(daysOff)
      .values({
        orgId,
        startsOn: form.from,
        endsOn: form.to,
        recursYearly: yearly,
        label,
        createdBy: args.actorId,
        createdVia: args.via,
      })
      .returning({ id: daysOff.id })
    if (!row) throw new ProjectsServiceError(500, "write_failed", "The day off was not saved.")
    id = row.id
    created = true
  }
  // A day off this week can put someone over: the leads' line follows after the commit.
  if (created) scheduleCapacityLines(orgId)
  const span = form.from === form.to ? form.days[0] : `${form.days[0]} to ${form.days.at(-1)}`
  return {
    id,
    resolved: { from: form.from, to: form.to, days: form.days },
    yearly,
    created,
    message: `${created ? "Recorded" : "Already recorded"} as a company day off: ${span}${
      yearly ? ", every year" : ""
    }. Capacity counts it from now; no task moved and nobody was asked anything.`,
  }
}

const RULE_NAMES: Record<EasterRule, string> = {
  good_friday: "Good Friday",
  easter_monday: "Easter Monday",
  ascension: "Ascension Day",
  whit_monday: "Whit Monday",
}

type SetDaysOffArgs = Parameters<typeof setDaysOff>[0]

/** One yearly row for an Easter-relative day: it counts from its next occurrence on. */
async function setRuleDayOff(args: SetDaysOffArgs): ReturnType<typeof setDaysOff> {
  const { tx, orgId, input } = args
  const rule = input.rule
  if (!isEasterRule(rule)) {
    throw new ProjectsServiceError(
      422,
      "bad_dates",
      "rule is one of good_friday, easter_monday, ascension, whit_monday. Nothing was recorded.",
    )
  }
  if (
    input.on !== undefined ||
    input.from !== undefined ||
    input.to !== undefined ||
    input.week !== undefined ||
    input.yearly === false
  ) {
    throw new ProjectsServiceError(
      422,
      "bad_dates",
      "rule is the whole date form: give it without on, from, to or week. Nothing was recorded.",
    )
  }
  const day = nextEasterRuleDay(rule, await today(tx, orgId, args.now))
  const label = input.label?.trim() ? input.label.trim().slice(0, LABEL_MAX) : RULE_NAMES[rule]
  const rows = await tx.select().from(daysOff).where(eq(daysOff.orgId, orgId))
  const same = rows.find((r) => r.recursRule === rule)
  const clash = rows.find(
    (r) => r.recursRule !== rule && r.startsOn === day && r.endsOn === day && r.recursYearly,
  )
  if (clash) {
    throw new ProjectsServiceError(
      409,
      "bad_dates",
      `A yearly day off already sits on ${dayLabel(day)}. Nothing was recorded.`,
    )
  }
  let id: string
  let created = false
  if (same) {
    id = same.id
    if (label !== same.label) {
      await tx.update(daysOff).set({ label, updatedAt: new Date() }).where(eq(daysOff.id, id))
    }
  } else {
    const [row] = await tx
      .insert(daysOff)
      .values({
        orgId,
        startsOn: day,
        endsOn: day,
        recursYearly: true,
        recursRule: rule,
        label,
        createdBy: args.actorId,
        createdVia: args.via,
      })
      .returning({ id: daysOff.id })
    if (!row) throw new ProjectsServiceError(500, "write_failed", "The day off was not saved.")
    id = row.id
    created = true
  }
  if (created) scheduleCapacityLines(orgId)
  const first = same ? ruleDay(same, day) : day
  const label1 = dayLabel(first)
  return {
    id,
    resolved: { from: first, to: first, days: [label1] },
    yearly: true,
    created,
    message: `${created ? "Recorded" : "Already recorded"} as a company day off every year on ${RULE_NAMES[rule]}, its date computed each year: next ${label1}. Capacity counts it from now; no task moved and nobody was asked anything.`,
  }
}

export async function listDaysOff(args: {
  tx: Tx
  orgId: string
  from?: string
  to?: string
  now?: Date
}): Promise<{ rows: DayOffView[] }> {
  const rows = await args.tx
    .select()
    .from(daysOff)
    .where(eq(daysOff.orgId, args.orgId))
    .orderBy(daysOff.startsOn, daysOff.endsOn)
  const from = args.from
  const to = args.to
  const kept =
    from || to
      ? rows.filter((r) =>
          r.recursYearly
            ? expandDaysOff(
                [{ startsOn: r.startsOn, endsOn: r.endsOn, yearly: true, rule: r.recursRule }],
                from ?? r.startsOn,
                to ?? `${Number((from ?? r.startsOn).slice(0, 4)) + 1}-12-31`,
              ).length > 0
            : (!to || r.startsOn <= to) && (!from || r.endsOn >= from),
        )
      : rows
  const day = await today(args.tx, args.orgId, args.now)
  return { rows: kept.map((r) => view(r, day)) }
}

export async function removeDaysOff(args: {
  tx: Tx
  orgId: string
  scopes: readonly string[]
  input: { id?: string; on?: string }
}): Promise<{ removed: DayOffView[]; fromCalendar: DayOffView[]; message: string }> {
  const { tx, orgId, input } = args
  requireSettingsAdmin(args.scopes)
  if ((input.id === undefined) === (input.on === undefined)) {
    throw new ProjectsServiceError(
      422,
      "bad_dates",
      "Give the id of a day off, or on (YYYY-MM-DD) for the rows covering that day. Nothing was removed.",
    )
  }
  let rows: Array<typeof daysOff.$inferSelect>
  if (input.id !== undefined) {
    rows = await tx
      .select()
      .from(daysOff)
      .where(and(eq(daysOff.orgId, orgId), eq(daysOff.id, input.id)))
  } else {
    const on = input.on as string
    rows = (await tx.select().from(daysOff).where(eq(daysOff.orgId, orgId))).filter(
      (r) =>
        expandDaysOff(
          [{ startsOn: r.startsOn, endsOn: r.endsOn, yearly: r.recursYearly, rule: r.recursRule }],
          on,
          on,
        ).length > 0,
    )
  }
  const typed = rows.filter((r) => r.sourceEventId === null)
  const imported = rows.filter((r) => r.sourceEventId !== null)
  for (const r of typed) await tx.delete(daysOff).where(eq(daysOff.id, r.id))
  const parts: string[] = []
  if (typed.length > 0) {
    parts.push(`Removed ${typed.map((r) => view(r).days.join(", ")).join("; ")}.`)
  }
  if (imported.length > 0) {
    parts.push(
      "Kept the days read from the shared calendar: change them in that calendar and they follow within a day.",
    )
  }
  if (rows.length === 0) parts.push("No company day off matched. Nothing was removed.")
  return {
    removed: typed.map((r) => view(r)),
    fromCalendar: imported.map((r) => view(r)),
    message: parts.join(" "),
  }
}
