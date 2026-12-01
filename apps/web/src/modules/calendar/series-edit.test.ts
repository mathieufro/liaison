// SPDX-License-Identifier: FSL-1.1-ALv2
import { expandRecurrence } from "@liaison/shared"
import { describe, expect, it } from "vitest"
import type { CalendarEventDto } from "./calendar-api"
import { eventTabEntityId, parseEventTabEntityId } from "./event-tabs"
import { buildRepeat, parseRepeat } from "./recurrence-rule"
import { expandEvents } from "./rrule-expand"
import {
  movedSeriesTimes,
  moveScopes,
  occurrenceView,
  scopeTarget,
  seriesContextOf,
  seriesMasterOf,
  seriesTimes,
} from "./series-edit"

const weekly: CalendarEventDto = {
  eventId: "m1",
  googleEventId: "g-m1",
  calendarId: "c1",
  title: "Standup",
  start: { dateTime: "2026-10-06T09:00:00.000Z", timeZone: "UTC" },
  end: { dateTime: "2026-10-06T09:30:00.000Z", timeZone: "UTC" },
  allDay: false,
  recurrence: ["RRULE:FREQ=WEEKLY"],
  recurringEventId: null,
  originalStartTime: null,
  status: "confirmed",
}
const at = { dateTime: "2026-10-20T09:00:00.000Z" }

describe("series editing", () => {
  it("names one occurrence of a series in the tab id, and reads it back", () => {
    const id = eventTabEntityId(weekly, at)
    expect(id).toBe("m1~20261020T090000Z")
    expect(parseEventTabEntityId(id)).toEqual({
      eventId: "m1",
      occurrence: { dateTime: "2026-10-20T09:00:00.000Z" },
    })
    expect(
      parseEventTabEntityId(eventTabEntityId({ ...weekly, allDay: true }, { date: "2026-10-20" })),
    ).toEqual({ eventId: "m1", occurrence: { date: "2026-10-20" } })
    // A one-off event keeps its own id.
    expect(eventTabEntityId({ ...weekly, recurrence: null }, at)).toBe("m1")
  })

  it("shows the series at the occurrence, with its length", () => {
    const shown = occurrenceView(weekly, at)
    expect(shown.start?.dateTime).toBe("2026-10-20T09:00:00.000Z")
    expect(shown.end?.dateTime).toBe("2026-10-20T09:30:00.000Z")
    const allDay = {
      ...weekly,
      allDay: true,
      start: { date: "2026-10-06" },
      end: { date: "2026-10-08" },
    }
    expect(occurrenceView(allDay, { date: "2026-10-20" })).toMatchObject({
      start: { date: "2026-10-20" },
      end: { date: "2026-10-22" },
    })
  })

  it("moves the whole series by what the occurrence moved, or not at all", () => {
    const same = {
      start: "2026-10-20T09:00:00.000Z",
      end: "2026-10-20T09:30:00.000Z",
      allDay: false,
    }
    expect(seriesTimes(weekly, at, same)).toEqual({})
    const later = {
      start: "2026-10-20T10:00:00.000Z",
      end: "2026-10-20T11:00:00.000Z",
      allDay: false,
    }
    expect(seriesTimes(weekly, at, later)).toEqual({
      start: "2026-10-06T10:00:00.000Z",
      end: "2026-10-06T11:00:00.000Z",
      allDay: false,
    })
  })

  it("targets the series, an occurrence by its original start, or an edited occurrence by id", () => {
    const ctx = seriesContextOf(weekly, at)
    expect(ctx).toEqual({ kind: "master", occurrence: at })
    expect(scopeTarget(weekly, ctx!, "following")).toEqual({
      eventId: "m1",
      scope: "following",
      occurrenceStart: "2026-10-20T09:00:00.000Z",
    })
    expect(scopeTarget(weekly, ctx!, "series")).toEqual({ eventId: "m1", scope: "series" })
    const exception = { ...weekly, eventId: "x1", recurrence: null, recurringEventId: "g-m1" }
    expect(seriesContextOf(exception, null)).toEqual({ kind: "exception" })
    expect(scopeTarget(exception, { kind: "exception" }, "following")).toEqual({
      eventId: "x1",
      scope: "following",
    })
    expect(seriesContextOf({ ...weekly, recurrence: null }, at)).toBeNull()
  })
})

describe("repeat rule editor", () => {
  it("round-trips interval, weekdays and both endings", () => {
    for (const line of [
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE",
      "RRULE:FREQ=DAILY;COUNT=5",
      "RRULE:FREQ=MONTHLY",
      "RRULE:FREQ=YEARLY;INTERVAL=3",
    ]) {
      expect(buildRepeat(parseRepeat([line], "UTC")!, false, "UTC")).toEqual([line])
    }
    const until = parseRepeat(["RRULE:FREQ=WEEKLY;UNTIL=20261231T235959Z"], "UTC")
    expect(until?.end).toEqual({ kind: "until", date: "2026-12-31" })
    expect(buildRepeat(until!, true, "UTC")).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20261231"])
  })

  it("leaves a rule it cannot show alone", () => {
    expect(parseRepeat(["RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=FR"], "UTC")).toBeNull()
    expect(parseRepeat(["RRULE:FREQ=MONTHLY;BYDAY=2TU"], "UTC")).toBeNull()
    expect(parseRepeat(null, "UTC")?.freq).toBe("none")
  })

  const daily = (date: string) => ({
    freq: "daily" as const,
    interval: 1,
    byDay: [],
    end: { kind: "until" as const, date },
  })
  /** The local days a daily series starting at `start` in `zone` occurs on, with that UNTIL. */
  const daysOf = (rrule: string, start: string, zone: string) =>
    expandRecurrence(
      {
        start: { dateTime: start, timeZone: zone },
        end: { dateTime: new Date(Date.parse(start) + 3_600_000).toISOString(), timeZone: zone },
        recurrence: [rrule],
      },
      new Date("2026-12-01T00:00:00Z"),
      new Date("2026-12-31T00:00:00Z"),
    ).occurrences.map((o) => o.start.toLocaleDateString("en-CA", { timeZone: zone }))

  it("ends a timed series at the end of its last day in the series' zone, east of UTC", () => {
    const [line] = buildRepeat(daily("2026-12-10"), false, "Pacific/Auckland")!
    // 10 Dec 23:59:59 in Auckland (UTC+13) is 10:59:59 UTC that day.
    expect(line).toBe("RRULE:FREQ=DAILY;UNTIL=20261210T105959Z")
    // A 09:00 series ending 10 Dec stops on 10 Dec, not 11 Dec.
    const days = daysOf(line!, "2026-12-07T20:00:00.000Z", "Pacific/Auckland")
    expect(days.at(-1)).toBe("2026-12-10")
    expect(parseRepeat([line!], "Pacific/Auckland")?.end).toEqual({
      kind: "until",
      date: "2026-12-10",
    })
    // An old UTC-midnight rule shows the day it really ends on there.
    expect(
      parseRepeat(["RRULE:FREQ=DAILY;UNTIL=20261210T235959Z"], "Pacific/Auckland")?.end,
    ).toEqual({ kind: "until", date: "2026-12-11" })
  })

  it("ends a timed series at the end of its last day in the series' zone, west of UTC", () => {
    const [line] = buildRepeat(daily("2026-12-10"), false, "America/Los_Angeles")!
    // 10 Dec 23:59:59 in Los Angeles (UTC-8) is 07:59:59 UTC on 11 Dec.
    expect(line).toBe("RRULE:FREQ=DAILY;UNTIL=20261211T075959Z")
    // An 18:00 series keeps its occurrence on the end day.
    const days = daysOf(line!, "2026-12-08T02:00:00.000Z", "America/Los_Angeles")
    expect(days.at(-1)).toBe("2026-12-10")
    expect(parseRepeat([line!], "America/Los_Angeles")?.end).toEqual({
      kind: "until",
      date: "2026-12-10",
    })
    expect(
      parseRepeat(["RRULE:FREQ=DAILY;UNTIL=20261210T235959Z"], "America/Los_Angeles")?.end,
    ).toEqual({ kind: "until", date: "2026-12-10" })
  })

  it("keeps a date UNTIL for an all-day series and a floating one as written", () => {
    expect(buildRepeat(daily("2026-12-10"), true, "Pacific/Auckland")).toEqual([
      "RRULE:FREQ=DAILY;UNTIL=20261210",
    ])
    expect(
      parseRepeat(["RRULE:FREQ=DAILY;UNTIL=20261210T235959"], "Pacific/Auckland")?.end,
    ).toEqual({ kind: "until", date: "2026-12-10" })
  })
})

describe("dragging an edited occurrence", () => {
  // The occurrence of 20 Oct, already moved to 21 Oct 10:00.
  const exception: CalendarEventDto = {
    ...weekly,
    eventId: "x1",
    googleEventId: "g-m1_20261020T090000Z",
    start: { dateTime: "2026-10-21T10:00:00.000Z", timeZone: "UTC" },
    end: { dateTime: "2026-10-21T10:30:00.000Z", timeZone: "UTC" },
    recurrence: null,
    recurringEventId: "g-m1",
    originalStartTime: { dateTime: "2026-10-20T09:00:00.000Z" },
  }
  const ctx = { kind: "exception" as const }
  // Dragged a day and an hour later, and made an hour long.
  const move = {
    start: "2026-10-22T11:00:00.000Z",
    end: "2026-10-22T12:00:00.000Z",
    allDay: false,
  }

  it("finds its series among the loaded events, on Google or not yet", () => {
    expect(seriesMasterOf(exception, [exception, weekly])).toBe(weekly)
    expect(seriesMasterOf(exception, [exception])).toBeNull()
    const local: CalendarEventDto = { ...weekly, eventId: "0A1B-2C3D", googleEventId: null }
    expect(seriesMasterOf({ ...exception, recurringEventId: "0a1b2c3d" }, [local])).toBe(local)
  })

  it("moves the whole series by the drag, never to the occurrence's own times", () => {
    const sent = movedSeriesTimes(exception, ctx, "series", move, weekly)
    expect(sent).not.toEqual(move)
    // The first occurrence (6 Oct 09:00) moves by a day and an hour, an hour long.
    expect(sent).toEqual({
      start: "2026-10-07T10:00:00.000Z",
      end: "2026-10-07T11:00:00.000Z",
      allDay: false,
    })
    // The occurrence itself, or the following ones: where it was dropped.
    expect(movedSeriesTimes(exception, ctx, "occurrence", move, weekly)).toEqual(move)
    expect(movedSeriesTimes(exception, ctx, "following", move, weekly)).toEqual(move)
  })

  it("sends nothing for the series when it is not loaded, and does not offer it", () => {
    expect(movedSeriesTimes(exception, ctx, "series", move, null)).toBeNull()
    expect(moveScopes(exception, ctx, move, null)).toEqual(["occurrence", "following"])
    expect(moveScopes(exception, ctx, move, weekly)).toEqual(["occurrence", "following", "series"])
  })

  it("keeps the series' own move for a drag of one of its occurrences", () => {
    const master = { kind: "master" as const, occurrence: at }
    const dragged = {
      start: "2026-10-20T10:00:00.000Z",
      end: "2026-10-20T10:30:00.000Z",
      allDay: false,
    }
    expect(movedSeriesTimes(weekly, master, "series", dragged, null)).toEqual(
      seriesTimes(weekly, at, dragged),
    )
    expect(moveScopes(weekly, master, dragged, null)).toEqual(["occurrence", "following", "series"])
  })
})

describe("declined look", () => {
  it("marks occurrences the account declined", () => {
    const declined = {
      ...weekly,
      attendees: [{ email: "me@x.example", self: true, responseStatus: "declined" }],
    }
    const occ = expandEvents([declined], new Date("2026-10-05"), new Date("2026-10-15"))
    expect(occ.length).toBeGreaterThan(0)
    expect(occ.every((o) => o.declined === true)).toBe(true)
    expect(
      expandEvents([weekly], new Date("2026-10-05"), new Date("2026-10-15"))[0]?.declined,
    ).toBeUndefined()
  })
})
