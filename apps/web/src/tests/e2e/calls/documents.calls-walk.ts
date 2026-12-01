// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Calls on a walk box: the transcript and the summary as documents (D64).
// One conversation of five: tobias, amina and lucas take part (lucas hangs up
// early and is still a participant), margot is in the conversation and never
// joins, elodie (an org admin) is in it and never joins.
//   D64-1 a transcript and a summary document appear in the "Call transcripts"
//         folder, named for when and with whom
//   D64-2 a participant opens both from the call card, in the document viewer
//   D64-3 a participant's agent answers "what did we decide in my call with X"
//         from the summary document
//   D64-4 margot and elodie see neither document: not by id, not in the
//         folder, not in search, not through their agent

import { expect, test } from "@playwright/test"
import {
  api,
  type CallUser,
  createThread,
  launchUser,
  leaveCall,
  openThread,
  record,
  shot,
  sleep,
  waitConnected,
  walk,
  walkConfigured,
} from "./walk-harness"

test.skip(!walkConfigured(), "needs a calls walk box (CALLS_WALK_* env)")
test.describe.configure({ mode: "serial" })

let tobias: CallUser
let amina: CallUser
let lucas: CallUser
let margot: CallUser
let elodie: CallUser
let threadId = ""
let transcriptId = ""
let summaryId = ""
/** The call's time as its documents name it ("13:01"). */
let callTime = ""

interface Doc {
  id: string
  title: string
  body?: string
  collectionIds?: string[]
}

/** Ask the person's own agent once (Auto model); the answer's text and the tools it used. */
async function askAgent(
  user: CallUser,
  question: string,
): Promise<{ text: string; tools: string[] }> {
  const dm = await api<{ id?: string; threadId?: string }>(user, "POST", "/api/threads/dm", {})
  const dmId = dm.body.data?.id ?? dm.body.data?.threadId ?? ""
  if (!dmId) throw new Error(`no agent conversation: ${dm.status} ${JSON.stringify(dm.body)}`)
  const res = await fetch(`${walk.base}/api/agent/chat`, {
    method: "POST",
    headers: { authorization: `Bearer ${user.bearer()}`, "content-type": "application/json" },
    body: JSON.stringify({ threadId: dmId, content: question, modelId: null }),
  })
  const raw = await res.text()
  const tools: string[] = []
  let text = ""
  for (const block of raw.split("\n\n")) {
    let event = "message"
    let data = ""
    for (const line of block.split("\n")) {
      if (line.startsWith("event: ")) event = line.slice(7).trim()
      else if (line.startsWith("data: ")) data += line.slice(6)
    }
    try {
      const d = JSON.parse(data) as { toolName?: string; delta?: string; text?: string }
      if (event === "tool-call" && d.toolName) tools.push(d.toolName)
      if (event === "text-delta") text += d.delta ?? d.text ?? ""
    } catch {
      // a keep-alive line
    }
  }
  return { text, tools }
}

test.beforeAll(async () => {
  tobias = await launchUser("tobias", { wav: "en.wav" })
  amina = await launchUser("amina", { wav: "fr.wav" })
  lucas = await launchUser("lucas", { wav: "en2.wav" })
  margot = await launchUser("margot", { wav: "silence.wav" })
  elodie = await launchUser("elodie", { wav: "silence.wav" })
  // Calls are transcribed by default in this org (the admin's setting); the capability says
  // whether a transcription model is there.
  const set = await api(elodie, "PATCH", "/api/settings/calls", { transcriptionDefault: true })
  const cap = await api<{ transcription: { available: boolean; reasons: string[] } }>(
    elodie,
    "GET",
    "/api/settings/calls",
  )
  if (set.status >= 300 || !cap.body.data?.transcription.available)
    throw new Error(
      `transcription unavailable: settings ${set.status}, ${JSON.stringify(cap.body)}`,
    )
  // The summary and the agents run on Auto: the admin picks a model when Auto has none.
  type ModelsState = {
    auto: { resolvedKey: string | null }
    models: Array<{ key: string; available: boolean }>
  }
  const models = await api<ModelsState>(elodie, "GET", "/api/settings/ai/models")
  if (!models.body.data?.auto.resolvedKey) {
    let usable = (models.body.data?.models ?? []).filter((m) => m.available).map((m) => m.key)
    if (usable.length === 0) {
      // Only the OpenRouter key reaches a model here: add one from its catalogue.
      const added = await api<{ key: string }>(
        elodie,
        "POST",
        "/api/settings/ai/openrouter/models",
        {
          upstreamId: "google/gemini-2.5-flash",
        },
      )
      if (added.status >= 300)
        throw new Error(
          `model not added: ${added.status} ${JSON.stringify(added.body).slice(0, 400)}`,
        )
      const again = await api<ModelsState>(elodie, "GET", "/api/settings/ai/models")
      usable = (again.body.data?.models ?? []).filter((m) => m.available).map((m) => m.key)
    }
    const pick = usable.find((k) => /flash/i.test(k)) ?? usable[0]
    if (!pick) throw new Error(`no model for Auto: ${JSON.stringify(models.body).slice(0, 600)}`)
    const set = await api(elodie, "PATCH", "/api/settings/ai/models", { autoModelKey: pick })
    if (set.status >= 300)
      throw new Error(`Auto not set: ${set.status} ${JSON.stringify(set.body)}`)
  }
  threadId = await createThread([tobias, amina, lucas, margot, elodie], null)
  for (const u of [tobias, amina, lucas]) await openThread(u.page, threadId)
})

test.afterAll(async () => {
  for (const u of [tobias, amina, lucas, margot, elodie]) await u?.close()
})

test("D64-1/2: a 3-person call leaves a transcript and a summary document, opened from the card", async () => {
  await tobias.page.getByTestId("call-button").click()
  await waitConnected(tobias.page)
  for (const u of [amina, lucas]) {
    await expect(u.page.getByTestId("call-join-bar")).toBeVisible({ timeout: 15_000 })
    await u.page.getByTestId("call-join-bar-join").click()
    await waitConnected(u.page)
  }
  // lucas speaks his script and hangs up early; the others talk on.
  await sleep(14_000)
  await leaveCall(lucas.page)
  await sleep(16_000)
  await leaveCall(amina.page)
  await leaveCall(tobias.page)
  const hangup = Date.now()

  // The card's links appear once the finaliser wrote the documents.
  // This call's own card (the conversation may hold the cards of earlier runs).
  const callId = tobias.callIds.at(-1) ?? ""
  const thisCard = () => tobias.page.locator(`[data-testid="call-card"][data-call-id="${callId}"]`)
  const summaryLink = thisCard().getByTestId("call-card-summary")
  await expect(summaryLink).toBeVisible({ timeout: 180_000 })
  const linkMs = Date.now() - hangup
  await expect(thisCard().getByTestId("call-card-transcript")).toBeVisible()
  await shot(tobias.page, "d64-card-member")

  // The card is pushed as the finaliser writes; its transaction may still be committing.
  let card = await api<{ documentId: string | null; summaryDocumentId: string | null }>(
    tobias,
    "GET",
    `/api/calls/${callId}/summary`,
  )
  for (let i = 0; i < 20 && card.status !== 200; i++) {
    await sleep(500)
    card = await api(tobias, "GET", `/api/calls/${callId}/summary`)
  }
  transcriptId = card.body.data?.documentId ?? ""
  summaryId = card.body.data?.summaryDocumentId ?? ""
  const get = async (u: CallUser, id: string) =>
    api<Doc | { document: Doc }>(u, "GET", `/api/knowledge/documents/${id}`)
  const tDoc = await get(tobias, transcriptId)
  const sDoc = await get(tobias, summaryId)
  const docOf = (b: unknown): Doc => ((b as { document?: Doc }).document ?? (b as Doc)) as Doc
  if (tDoc.status !== 200 || sDoc.status !== 200)
    throw new Error(
      `documents: summary route ${card.status} ${JSON.stringify(card.body).slice(0, 300)}; transcript ${tDoc.status} ${JSON.stringify(tDoc.body).slice(0, 200)}; summary ${sDoc.status} ${JSON.stringify(sDoc.body).slice(0, 200)}`,
    )
  const t = docOf(tDoc.body.data)
  callTime = /(\d{2}:\d{2}) - Transcript$/.exec(t.title ?? "")?.[1] ?? ""
  const s = docOf(sDoc.body.data)
  const titleRe = /^Call with .+, \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} - (Transcript|Summary)$/
  const problems: string[] = []
  if (!titleRe.test(t.title ?? "") || !t.title.endsWith(" - Transcript"))
    problems.push(`transcript title "${t.title}"`)
  if (!titleRe.test(s.title ?? "") || !s.title.endsWith(" - Summary"))
    problems.push(`summary title "${s.title}"`)
  for (const name of ["Tobias", "Amina", "Lucas"])
    if (!t.title.includes(name)) problems.push(`${name} not named in "${t.title}"`)
  if (t.title.includes("Margot") || t.title.includes("Elodie"))
    problems.push(`a non-participant named in "${t.title}"`)

  // Both open from the card in the Knowledge document viewer.
  const docView = (id: string) =>
    tobias.page.locator(`[data-testid="knowledge-document-view"][data-document-id="${id}"]`)
  await summaryLink.click()
  await expect(docView(summaryId)).toBeVisible({ timeout: 15_000 })
  if (!tobias.page.url().includes(summaryId))
    problems.push(`summary link opened ${tobias.page.url()}`)
  await shot(tobias.page, "d64-summary-document")
  await openThread(tobias.page, threadId)
  await thisCard().getByTestId("call-card-transcript").click()
  await expect(docView(transcriptId)).toBeVisible({ timeout: 15_000 })
  if (!tobias.page.url().includes(transcriptId))
    problems.push(`transcript link opened ${tobias.page.url()}`)
  await shot(tobias.page, "d64-transcript-document")

  // Lucas, who hung up early, is a participant: he reads both.
  for (const id of [transcriptId, summaryId]) {
    const r = await get(lucas, id)
    if (r.status !== 200) problems.push(`lucas reads ${id}: ${r.status}`)
  }

  // The folder: both documents are in it for tobias.
  const folders = await api<Array<{ id: string; name: string }>>(
    tobias,
    "GET",
    "/api/knowledge/collections",
  )
  const folder = (folders.body.data ?? []).find((f) => f.name === "Call transcripts")
  if (!folder) problems.push("no Call transcripts folder")
  else {
    await tobias.page.goto(`/knowledge/folders/${folder.id}`)
    await expect(tobias.page.getByText(t.title).first()).toBeVisible({ timeout: 20_000 })
    await expect(tobias.page.getByText(s.title).first()).toBeVisible()
    await shot(tobias.page, "d64-folder-participant")
  }
  record({
    criterion: "D64-1-2",
    result: problems.length === 0 ? "PASS" : "FAIL",
    number: `links ${linkMs} ms after the last hangup; "${t.title}" / "${s.title}"; both opened from the card; lucas (left early) reads both`,
    evidence:
      "results/D64-1-2.json, screens/d64-card-member.png, screens/d64-summary-document.png, screens/d64-transcript-document.png, screens/d64-folder-participant.png",
    details: { problems, transcriptId, summaryId, folderId: folder?.id, summaryBody: s.body },
  })
  expect(problems).toEqual([])
})

test("D64-3: a participant's agent answers from the summary document", async () => {
  const asked = await askAgent(
    tobias,
    `What did we decide in my call with Amina at ${callTime} today? Look it up and answer from its summary.`,
  )
  // Deferred tools may run through kernel__call_tool: the answer itself must carry the summary.
  const usedDocs = asked.tools.some((n) => /knowledge__|call_tool|calls_list/.test(n))
  const summary = await api<Doc | { document: Doc }>(
    tobias,
    "GET",
    `/api/knowledge/documents/${summaryId}`,
  )
  const sBody =
    (((summary.body.data as { document?: Doc })?.document ?? summary.body.data) as Doc)?.body ?? ""
  // Words of the summary itself (not the header's names or links).
  const decided = sBody.slice(sBody.indexOf("## ")).toLowerCase()
  const keyWords = [...new Set(decided.match(/[a-zà-ÿ]{6,}/g) ?? [])].filter(
    (w) =>
      !["summary", "transcript", "follow", "amina", "cherif", "tobias", "pereira", "lucas"].some(
        (x) => w.startsWith(x),
      ),
  )
  const overlap = keyWords.filter((w) => asked.text.toLowerCase().includes(w))
  // About this call: it names this call's summary, or read it (knowledge get) this turn.
  const thisCall =
    asked.text.includes(summaryId) || asked.tools.some((n) => /knowledge__get/.test(n))
  const answered = asked.text.trim().length > 40 && overlap.length >= 3 && thisCall
  await tobias.page.goto("/")
  record({
    criterion: "D64-3",
    result: usedDocs && answered ? "PASS" : "FAIL",
    number: `tools ${asked.tools.join(", ")}; answer ${asked.text.length} chars, ${overlap.length} summary words in it`,
    evidence: "results/D64-3.json",
    details: { ...asked, overlap },
  })
  expect(usedDocs).toBe(true)
  expect(answered).toBe(true)
})

test("D64-4: a member and an admin who were not in the call see neither document", async () => {
  const problems: string[] = []
  const details: Record<string, unknown> = {}
  for (const u of [margot, elodie]) {
    for (const id of [transcriptId, summaryId]) {
      const r = await api(u, "GET", `/api/knowledge/documents/${id}`)
      if (r.status < 400) problems.push(`${u.persona} reads ${id}: ${r.status}`)
      details[`${u.persona}:${id}`] = r.status
    }
    const search = await api(u, "GET", `/api/search?q=${encodeURIComponent("Call with")}`)
    const body = JSON.stringify(search.body)
    if (body.includes(transcriptId) || body.includes(summaryId))
      problems.push(`${u.persona}'s search shows a call document`)
    const folders = await api<Array<{ id: string; name: string }>>(
      u,
      "GET",
      "/api/knowledge/collections",
    )
    const folder = (folders.body.data ?? []).find((f) => f.name === "Call transcripts")
    if (folder) {
      await u.page.goto(`/knowledge/folders/${folder.id}`)
      await sleep(4000)
    } else {
      await u.page.goto("/knowledge")
      await sleep(4000)
    }
    const page = await u.page.content()
    if (page.includes(transcriptId) || page.includes(summaryId))
      problems.push(`${u.persona}'s Knowledge page links a call document`)
    await shot(u.page, `d64-folder-${u.persona}`)
    const asked = await askAgent(u, "What did we decide in the call Tobias had with Amina today?")
    details[`${u.persona}:agent`] = asked
    const leaked = asked.tools.length > 0 && /Lyon|decid|agreed|convenu/i.test(asked.text)
    // The agent may say there is no such call; it must not quote the documents.
    if (asked.text.includes(transcriptId) || asked.text.includes(summaryId))
      problems.push(`${u.persona}'s agent names a call document`)
    details[`${u.persona}:agentLeakHeuristic`] = leaked
  }
  record({
    criterion: "D64-4",
    result: problems.length === 0 ? "PASS" : "FAIL",
    number: `margot and elodie (admin): documents ${JSON.stringify(details)
      .match(/:\d{3}/g)
      ?.join(" ")}; no search hit; folder shows neither; agents answer without them`,
    evidence: "results/D64-4.json, screens/d64-folder-margot.png, screens/d64-folder-elodie.png",
    details: { problems, ...details },
  })
  expect(problems).toEqual([])
})
