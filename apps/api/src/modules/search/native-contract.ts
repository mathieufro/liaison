// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The native apps' contract for search (routes.ts). Response shapes are read
// off service.ts: globalSearch (GlobalSearchResponse) and pageSearch
// (PageSearchResponse, whose hits are the index documents themselves, so a
// hit is an open object: its declared keys are the ones every hit carries or
// may carry, the rest depends on the entity).
import { z } from "zod"
import { registerNativeRoute } from "~/lib/native-contract"

const searchEntitySchema = z.object({
  id: z.string(),
  app: z.string(),
  entityType: z.string(),
  label: z.string(),
  title: z.string().nullable(),
  handle: z.string().nullable().optional(),
  /** `internal`, or the external source that answered it. */
  source: z.string().optional(),
})

/** Per external source, its next page cursor (null: exhausted). Echo it back as `?cursors=` (JSON). */
const externalCursorsSchema = z.record(z.string(), z.string().nullable())

registerNativeRoute({
  method: "GET",
  path: "/api/search",
  operationId: "searchAll",
  summary:
    "Grouped search over everything the caller may read (threads, people, contacts, entities); `?q`, `?limit`. 503 SEARCH_UNAVAILABLE while the index is down.",
  auth: "bearer",
  response: z.object({
    threads: z.array(
      z.object({ id: z.string(), title: z.string().nullable(), handle: z.string() }),
    ),
    users: z.array(z.object({ id: z.string(), name: z.string(), email: z.string().nullable() })),
    contacts: z.array(z.object({ id: z.string(), name: z.string(), email: z.string().nullable() })),
    entities: z.array(searchEntitySchema),
    externalCursors: externalCursorsSchema,
  }),
  errors: { 503: ["SEARCH_UNAVAILABLE"] },
})

/** One hit of a results page: an index document (open), with the keys every reader relies on. */
const searchHitSchema = z.looseObject({
  id: z.string(),
  app: z.string(),
  entity_type: z.string(),
  /** The entity's own id when the document id is composite. */
  entity_id: z.string().optional(),
  title: z.string().nullable().optional(),
  body: z.string().nullable().optional(),
  handle: z.string().nullable().optional(),
  source: z.string().optional(),
  /** A kernel message hit: its conversation. */
  thread_id: z.string().optional(),
  /** A kernel message hit inside a reply thread: the root message (null on the main line). */
  replyRootId: z.string().nullable().optional(),
})

registerNativeRoute({
  method: "GET",
  path: "/api/search/page",
  operationId: "searchPage",
  summary:
    "One page of search results, global or scoped (`?app`, `?entityType`, `?filters`); `?q`, `?limit`, `?offset`. A next page exists while `offset + hits < total`.",
  auth: "bearer",
  response: z.array(searchHitSchema),
  meta: z.object({
    total: z.number().int(),
    limit: z.number().int(),
    offset: z.number().int(),
    externalCursors: externalCursorsSchema,
  }),
  errors: { 400: ["UNKNOWN_FILTER", "VALIDATION_ERROR"], 503: ["SEARCH_UNAVAILABLE"] },
})
