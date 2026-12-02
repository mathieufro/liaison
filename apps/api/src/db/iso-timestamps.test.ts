// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Raw SQL rows carry timestamps as ISO 8601: the pool's parser rewrites
// Postgres' text form, keeps every fractional digit, and leaves values it does
// not name alone. Pure: no database.
import { describe, expect, test } from "bun:test"
import { pgTable, timestamp } from "drizzle-orm/pg-core"
import { drizzle } from "drizzle-orm/postgres-js"
import postgres from "postgres"
import { pgTimestampToIso, useIsoTimestamps } from "~/db/iso-timestamps"

describe("pgTimestampToIso", () => {
  test("timestamptz text becomes ISO 8601, a zero offset as Z", () => {
    expect(pgTimestampToIso("2026-12-02 14:03:11.123+00")).toBe("2026-12-02T14:03:11.123Z")
    expect(pgTimestampToIso("2026-12-02 14:03:11+00")).toBe("2026-12-02T14:03:11Z")
    expect(pgTimestampToIso("2026-12-02 14:03:11.123+00:00")).toBe("2026-12-02T14:03:11.123Z")
  })

  test("microseconds are kept, so the instant is the same one Postgres holds", () => {
    expect(pgTimestampToIso("2026-12-02 14:03:11.123456+00")).toBe("2026-12-02T14:03:11.123456Z")
  })

  test("another offset becomes +HH:MM", () => {
    expect(pgTimestampToIso("2026-12-02 15:03:11.5+01")).toBe("2026-12-02T15:03:11.5+01:00")
    expect(pgTimestampToIso("2026-12-02 19:33:11+05:30")).toBe("2026-12-02T19:33:11+05:30")
    expect(pgTimestampToIso("2026-12-02 09:03:11-05")).toBe("2026-12-02T09:03:11-05:00")
  })

  test("a timestamp without zone stays without one", () => {
    expect(pgTimestampToIso("2026-12-02 14:03:11.123")).toBe("2026-12-02T14:03:11.123")
  })

  test("the result names the same instant as the text", () => {
    for (const text of ["2026-12-02 14:03:11.123+00", "2026-12-02 15:03:11.123+01"]) {
      expect(Date.parse(pgTimestampToIso(text))).toBe(Date.parse("2026-12-02T14:03:11.123Z"))
    }
  })

  test("values the pattern does not name pass unchanged", () => {
    for (const v of [
      "infinity",
      "-infinity",
      "0044-03-15 12:00:00+00 BC",
      "1890-01-01 00:00:00+00:09:21",
      "2026-12-02T14:03:11.123Z",
    ]) {
      expect(pgTimestampToIso(v)).toBe(v)
    }
  })
})

describe("useIsoTimestamps on a drizzle pool", () => {
  // No connection is made: the parsers are read off the client's options.
  const client = postgres("postgres://user:pw@127.0.0.1:1/none", { max: 1 })
  drizzle(client)
  useIsoTimestamps(client)
  const parsers = client.options.parsers

  test("timestamptz and timestamp columns parse to ISO text", () => {
    expect(parsers[1184]?.("2026-12-02 14:03:11.123+00")).toBe("2026-12-02T14:03:11.123Z")
    expect(parsers[1114]?.("2026-12-02 14:03:11.123")).toBe("2026-12-02T14:03:11.123")
  })

  test("drizzle's column mappers still read the ISO text as the same Date", () => {
    const t = pgTable("t", {
      tz: timestamp("tz", { withTimezone: true }),
      naive: timestamp("naive"),
    })
    const at = new Date("2026-12-02T14:03:11.123Z")
    expect(t.tz.mapFromDriverValue(String(parsers[1184]?.("2026-12-02 14:03:11.123+00")))).toEqual(
      at,
    )
    expect(t.naive.mapFromDriverValue(String(parsers[1114]?.("2026-12-02 14:03:11.123")))).toEqual(
      at,
    )
  })
})
