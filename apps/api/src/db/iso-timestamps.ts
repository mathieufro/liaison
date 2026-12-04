// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Every timestamp a raw SQL row carries reaches JSON as ISO 8601.
//
// drizzle's postgres-js driver turns off postgres.js's own date parsing (it
// installs an identity parser for the date and time types, so its column
// mappers can read the text). A drizzle select maps a timestamptz column to a
// Date, which JSON writes as ISO; but a raw row (`tx.execute(sql...)`, the
// tagged `sql` client, the sandbox bridge's rows) kept Postgres' own text,
// "2026-12-02 14:03:11.123456+00": a space for the T and an hour-only offset,
// which strict ISO readers (the native apps, Safari's Date) refuse.
//
// So the pool's parser for timestamptz and timestamp rewrites that text into
// ISO 8601, as text: the type stays a string, nothing is rounded (Postgres'
// microseconds are kept, so a cursor or version token read from a row and sent
// back to SQL still names the same instant), and drizzle's own mappers read
// the ISO form as they read the old one (`new Date(iso)`; a timestamp without
// zone gets its "+0000" appended, which `2026-12-02T14:03:11.123+0000` parses).
//
// What stays Postgres text: an explicit `::text` cast (the column is then a
// text column), and values the pattern does not name (`infinity`, a BC date,
// an offset with seconds from before standard time): those pass unchanged.
import type postgres from "postgres"

/** OIDs of `timestamp` and `timestamptz` (pg_type). */
const TIMESTAMP_OID = 1114
const TIMESTAMPTZ_OID = 1184

/** Postgres' text output of a timestamp(tz) with DateStyle ISO. */
const PG_TIMESTAMP =
  /^(\d{4,}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)(?:([+-])(\d{2})(?::?(\d{2}))?)?$/

/**
 * Postgres' text form of a timestamp ("2026-12-02 14:03:11.123+00") as ISO 8601
 * ("2026-12-02T14:03:11.123Z"): a zero offset is "Z", another one "+HH:MM", and
 * a timestamp without zone stays without one. Fractional seconds are kept as
 * written. A value already in ISO form, or one the pattern does not name, is
 * returned unchanged.
 */
export function pgTimestampToIso(text: string): string {
  const m = PG_TIMESTAMP.exec(text)
  if (!m) return text
  const [, day, time, sign, hours, minutes] = m
  if (sign === undefined) return `${day}T${time}`
  const mm = minutes ?? "00"
  const zone = hours === "00" && mm === "00" ? "Z" : `${sign}${hours}:${mm}`
  return `${day}T${time}${zone}`
}

/**
 * Makes `client` read timestamp and timestamptz columns as ISO 8601 text.
 * Call it after `drizzle(client)`, which installs the identity parsers this
 * replaces.
 */
export function useIsoTimestamps(client: postgres.Sql): void {
  const parse = (value: string): string => pgTimestampToIso(value)
  client.options.parsers[TIMESTAMPTZ_OID] = parse
  client.options.parsers[TIMESTAMP_OID] = parse
}
