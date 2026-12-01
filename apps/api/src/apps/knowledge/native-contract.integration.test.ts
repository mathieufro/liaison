// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The knowledge routes the native apps call (native-contract.ts), asked as a
// native app asks them: under test every answer of a registered route is checked
// against its declared contract (lib/native-contract.ts), so a field the handler
// adds, drops or retypes fails here.
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from "bun:test"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { app } from "~/app"
import {
  createKnowledgeSourceRegistry,
  type KnowledgeSourceRegistry,
} from "~/apps/knowledge/federated-search"
import { collectionTreeNodeSchema } from "~/apps/knowledge/native-contract"
import { knowledgeActorFromContext } from "~/apps/knowledge/service"
import { linkRemoteDocument } from "~/apps/knowledge/source-links"
import { createSyncedSource } from "~/apps/knowledge/synced-sources"
import { withRlsContext } from "~/db/rls"
import { isJobWorkerRegistered, registerJobWorker } from "~/infra/jobs/jobs"
import * as minimal from "~/seed/tiers/minimal"
import { nativeRequest } from "~/tests/helpers/native-request"
import { createTestOrg } from "~/tests/helpers/org"
import { acquireTestLock, releaseTestLock } from "~/tests/route-test-setup"

setDefaultTimeout(120_000)

let admin: minimal.Session
const PROBE = process.env.KNOWLEDGE_CONTRACT_PROBE === "1"

interface Answer {
  status: number
  body: { data?: any; meta?: unknown; error?: { code?: string; message?: string } } | null
}

async function ask(method: string, path: string, json?: unknown): Promise<Answer> {
  const res = await nativeRequest(app, `/api/knowledge${path}`, {
    method,
    token: admin.bearer,
    ...(json !== undefined ? { json } : {}),
  })
  const text = await res.text()
  const body = text === "" ? null : JSON.parse(text)
  if (PROBE) console.log(`PROBE ${method} ${path} ${res.status} ${text}`)
  return { status: res.status, body }
}

async function ok(method: string, path: string, json?: unknown, status = 200): Promise<any> {
  const a = await ask(method, path, json)
  if (PROBE) return a.body?.data
  expect({ route: `${method} ${path}`, status: a.status, error: a.body?.error }).toEqual({
    route: `${method} ${path}`,
    status,
    error: undefined,
  })
  return a.body?.data
}

function stubRegistry(): KnowledgeSourceRegistry {
  const reg = createKnowledgeSourceRegistry()
  reg.register({
    source: "google-drive",
    searchRemote: async () => ({
      hits: [],
      status: { source: "google-drive", state: "complete", retryable: false },
    }),
    getRemoteMetadata: async () => ({
      source: "google-drive",
      externalId: "x",
      title: "Remote plan",
      url: "https://drive.example.com/x",
    }),
  })
  return reg
}

beforeAll(async () => {
  await acquireTestLock()
  // Run now enqueues; this process hosts no worker, so the job only needs a handler.
  if (!isJobWorkerRegistered("knowledge", "sync-source"))
    registerJobWorker("knowledge", "sync-source", async () => {})
  admin = await minimal.adminSession((await createTestOrg()).id)
})
afterAll(releaseTestLock)

describe("knowledge routes answer their native contract", () => {
  it("home, folders, pages, sharing, search, versions, trash", async () => {
    await ok("GET", "/home")
    const folder = await ok("POST", "/collections", { name: "Handbook" }, 201)
    const sub = await ok(
      "POST",
      "/collections",
      { name: "Onboarding", parentCollectionId: folder.id },
      201,
    )
    await ok("GET", "/collections")
    const tree = await ok("GET", "/collections/tree")
    if (!PROBE) {
      // The published node keeps `children` open; every level has the node's shape.
      expect(z.array(collectionTreeNodeSchema).safeParse(tree).success).toBe(true)
      expect(JSON.stringify(tree)).toContain(sub.id)
    }
    await ok("PATCH", `/collections/${sub.id}`, { description: "First week" })

    const doc = await ok(
      "POST",
      "/documents",
      {
        documentScope: "organization",
        title: "Expenses",
        summary: "How to file expenses",
        body: "# Expenses\n\nFile them by the 5th.",
        collectionIds: [folder.id],
        tagNames: ["finance"],
      },
      201,
    )
    const other = await ok(
      "POST",
      "/documents",
      { documentScope: "personal", title: "My notes", body: "See [[Expenses]]", collectionIds: [] },
      201,
    )
    await ok("GET", "/documents")
    await ok("GET", "/documents?filter=unfiled")
    const read = await ok("GET", `/documents/${doc.id}`)
    const patched = await ok("PATCH", `/documents/${doc.id}`, {
      body: "# Expenses\n\nFile them by the 10th.",
      revision: read.revision,
    })
    await ok("POST", `/documents/${doc.id}/verify`, { revision: patched.revision })
    await ok("GET", `/documents/${doc.id}/sharing`)
    await ok("PUT", `/documents/${doc.id}/sharing`, {
      orgAccess: "viewer",
      editScope: null,
      shares: [{ userId: admin.userId, role: "editor" }],
    })
    await ok("GET", "/members")
    await ok("GET", "/roles")
    await ok("POST", "/search", { query: "expenses" })
    await ok("POST", "/search", { query: "expenses", mode: "both" })
    await ok("GET", "/tags")
    await ok("POST", "/tags", { name: `t-${randomUUID().slice(0, 8)}` }, 201)
    await ok(
      "POST",
      `/collections/${sub.id}/members`,
      { targetType: "document", targetId: doc.id },
      201,
    )
    await ok("DELETE", `/collections/${sub.id}/members`, {
      targetType: "document",
      targetId: doc.id,
    })

    await ok("GET", `/collections/${sub.id}/page`)
    await ok("POST", `/collections/${sub.id}/page`, { body: "Welcome" }, 201)
    await ok("GET", `/collections/${sub.id}/page`)
    await ok("POST", "/documents/resolve", { ids: [doc.id, other.id] })
    await ok("GET", "/documents/pick?q=Exp")
    await ok("GET", `/documents/${doc.id}/backlinks`)
    await ok("POST", `/documents/${doc.id}/move`, {
      fromCollectionId: folder.id,
      toCollectionId: sub.id,
    })

    const versions = await ok("GET", `/documents/${doc.id}/versions`)
    const vid = versions[versions.length - 1].id
    await ok("GET", `/documents/${doc.id}/versions/${vid}`)
    const now = await ok("GET", `/documents/${doc.id}`)
    await ok("POST", `/documents/${doc.id}/versions/${vid}/restore`, { revision: now.revision })
    await ok(
      "POST",
      `/documents/${doc.id}/versions`,
      { title: "Expenses", body: "draft", baseRevision: 0 },
      201,
    )

    await ok("POST", `/documents/${doc.id}/archive`)
    await ok("POST", `/documents/${doc.id}/restore`)

    const blank = await ok(
      "POST",
      "/documents",
      { documentScope: "personal", title: "Untitled", body: "", collectionIds: [] },
      201,
    )
    await ok("POST", `/documents/${blank.id}/discard-untouched`)
    await ok("POST", `/documents/${other.id}/trash`)
    await ok("GET", "/trash")
    await ok("GET", `/trash/${other.id}`)
    await ok("DELETE", `/documents/${other.id}`)
    await ok("POST", `/collections/${sub.id}/archive`)
  })

  it("source links, sources and synced sources", async () => {
    const ctx = {
      orgId: admin.orgId,
      userId: admin.userId,
      scopes: ["*"],
      dimensionGrants: { "*": ["*"] },
    }
    const actor = knowledgeActorFromContext(ctx)
    const link = await linkRemoteDocument(
      (fn) => withRlsContext({ actorType: "user" as const, ...ctx }, fn),
      { source: "google-drive", externalId: "x", title: "Remote plan" },
      stubRegistry(),
      actor,
    )
    await ok("GET", `/source-links/${link.id}`)
    await ok("POST", `/source-links/${link.id}/archive`)

    await ok("GET", "/sources/knowledge")
    await ok("GET", "/synced-sources")
    await ok("GET", "/synced-sources/kinds")
    const synced = await withRlsContext({ actorType: "user" as const, ...ctx }, (tx) =>
      createSyncedSource(
        tx,
        {
          appName: "google-drive",
          folderRef: `ref-${randomUUID()}`,
          displayName: "Drive",
          scope: "organization",
          syncIntervalSeconds: 3600,
          defaultSensitivity: "internal",
        },
        actor,
        { skipPrecheck: true },
      ),
    )
    await ok("GET", "/synced-sources")
    await ok("PATCH", `/synced-sources/${synced.id}`, { displayName: "Team drive" })
    const now = await ok("POST", `/synced-sources/${synced.id}/run-now`)
    expect(now?.enqueued).toBe(true)
    await ok("DELETE", `/synced-sources/${synced.id}`)
    expect((await ask("POST", `/synced-sources/${randomUUID()}/run-now`)).status).toBe(404)

    // Linking a remote document, and syncing a folder, of an app this workspace has
    // not connected: the declared refusals.
    const link2 = await ask("POST", "/source-links", {
      source: "google-drive",
      externalId: "y",
      title: "Remote brief",
    })
    expect([422, 503]).toContain(link2.status)
    const folder = await ask("POST", "/synced-sources", {
      appName: "google-drive",
      folderRef: `ref-${randomUUID()}`,
      displayName: "Drive",
      scope: "organization",
      syncIntervalSeconds: 3600,
    })
    expect([422, 503]).toContain(folder.status)
  })
})
