// SPDX-License-Identifier: FSL-1.1-ALv2
// Home's Today: a meeting seen through two of the viewer's calendars is listed once.
import { describe, expect, it } from "vitest"
import type { CalendarEventDto } from "~/modules/calendar/calendar-api"
import { nextEventsToday } from "~/modules/shell/home-agents-store"

const event = (over: Partial<CalendarEventDto>): CalendarEventDto =>
  ({
    eventId: "row-a",
    calendarId: "c1",
    googleEventId: "g-comex",
    title: "Comex",
    status: "confirmed",
    start: { dateTime: "2026-03-29T15:00:00Z" },
    end: { dateTime: "2026-03-29T16:00:00Z" },
    ...over,
  }) as CalendarEventDto

describe("Home Today", () => {
  const now = new Date("2026-03-29T10:00:00Z")

  it("lists an invitation seen through two calendars once", () => {
    const rows = nextEventsToday([event({}), event({ eventId: "row-b", calendarId: "c2" })], now)
    expect(rows.map((r) => r.title)).toEqual(["Comex"])
  })

  it("keeps two meetings without a Google id apart", () => {
    const rows = nextEventsToday(
      [
        event({ googleEventId: null }),
        event({ eventId: "row-b", calendarId: "c2", googleEventId: null }),
      ],
      now,
    )
    expect(rows).toHaveLength(2)
  })
})
