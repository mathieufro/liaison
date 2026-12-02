// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The stand-in's answers, in Graph's shapes, for the reads the ads app makes of Meta
// (`bundled-apps/ads/src/reads.ts`): the ad account, its campaigns, ad sets and ads (by account,
// campaign or ad set, or one object by id), their insights (synchronous, or as an async report
// run the app starts, polls and pages), and empty audience, media and Page lists.
//
// The account is the products world's: four campaigns for the studio monitors and the audio
// interface, each with its ad sets and ads. Delivery is a pure function of the campaign, the day
// and the anchor the seed stored, so a figure never moves between two reads of one day.
//
// Anything but a read (a new campaign, a pause, a budget) is refused in Meta's own error shape
// and nothing is kept: the stand-in can never spend. An unknown object answers Graph's #100.
import { demoMetaAnchorOf } from "./connection"
import { DEMO_META_AD_ACCOUNT, DEMO_META_PAGE_ID } from "./sentinel"

const DAY_MS = 86_400_000

interface Campaign {
  id: string
  name: string
  objective: string
  status: "ACTIVE" | "PAUSED"
  /** Minor units a day; null for a lifetime budget. */
  dailyBudget: number | null
  lifetimeBudget: number | null
  /** Days before the anchor it started, and (paused) stopped delivering. */
  startedDaysAgo: number
  stoppedDaysAgo: number | null
  /** What a day of its delivery looks like at full budget. */
  cpmMinor: number
  ctrBp: number
  purchasesPerThousandClicks: number
  adsets: Array<{
    id: string
    name: string
    audience: string
    ads: Array<{ id: string; name: string }>
  }>
}

const CAMPAIGNS: readonly Campaign[] = [
  {
    id: "120210000000000101",
    name: "Studio monitors, prospecting EU",
    objective: "OUTCOME_SALES",
    status: "ACTIVE",
    dailyBudget: 4_500,
    lifetimeBudget: null,
    startedDaysAgo: 48,
    stoppedDaysAgo: null,
    cpmMinor: 780,
    ctrBp: 135,
    purchasesPerThousandClicks: 14,
    adsets: [
      {
        id: "120210000000000201",
        name: "Home studio producers, FR DE NL",
        audience: "Interests: music production, home recording; 25 to 54",
        ads: [
          { id: "120210000000000301", name: "RM-5 in a bedroom studio, 15 s video" },
          { id: "120210000000000302", name: "RM-5 carousel, frequency response" },
        ],
      },
      {
        id: "120210000000000202",
        name: "Lookalike 2%, past buyers",
        audience: "Lookalike of the store's buyers, EU",
        ads: [{ id: "120210000000000303", name: "RM-5 reviews quote card" }],
      },
    ],
  },
  {
    id: "120210000000000102",
    name: "Retargeting, cart and product page visitors",
    objective: "OUTCOME_SALES",
    status: "ACTIVE",
    dailyBudget: 1_500,
    lifetimeBudget: null,
    startedDaysAgo: 90,
    stoppedDaysAgo: null,
    cpmMinor: 1_420,
    ctrBp: 210,
    purchasesPerThousandClicks: 38,
    adsets: [
      {
        id: "120210000000000203",
        name: "Viewed or added to cart, last 30 days",
        audience: "Website visitors, 30 days, excluding buyers",
        ads: [{ id: "120210000000000304", name: "Free shipping reminder, dynamic product ad" }],
      },
    ],
  },
  {
    id: "120210000000000103",
    name: "Interface launch, video views",
    objective: "OUTCOME_AWARENESS",
    status: "PAUSED",
    dailyBudget: null,
    lifetimeBudget: 250_000,
    startedDaysAgo: 70,
    stoppedDaysAgo: 40,
    cpmMinor: 420,
    ctrBp: 60,
    purchasesPerThousandClicks: 4,
    adsets: [
      {
        id: "120210000000000204",
        name: "Guitarists and podcasters, EU and UK",
        audience: "Interests: guitar, podcasting; 18 to 44",
        ads: [{ id: "120210000000000305", name: "Interface unboxing, 30 s video" }],
      },
    ],
  },
  {
    id: "120210000000000104",
    name: "Dealer locator, Germany",
    objective: "OUTCOME_TRAFFIC",
    status: "PAUSED",
    dailyBudget: 800,
    lifetimeBudget: null,
    startedDaysAgo: 30,
    stoppedDaysAgo: 9,
    cpmMinor: 650,
    ctrBp: 95,
    purchasesPerThousandClicks: 0,
    adsets: [
      {
        id: "120210000000000205",
        name: "Within 40 km of a dealer, DE",
        audience: "Locations around the German dealers' showrooms",
        ads: [{ id: "120210000000000306", name: "Hear them at Klangwerk Berlin" }],
      },
    ],
  },
]

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

function graphError(status: number, code: number, message: string): Response {
  return json(status, {
    error: { message, type: "OAuthException", code, fbtrace_id: "DemoStandIn" },
  })
}

const unsupported = (path: string) =>
  graphError(
    400,
    100,
    `Unsupported get request. Object with ID '${path.replace(/^\//, "")}' does not exist.`,
  )

const civil = (d: Date) => d.toISOString().slice(0, 10)

/** A whole-second Graph timestamp, `2026-11-02T10:00:00+0000`. */
const graphTime = (d: Date) => `${d.toISOString().slice(0, 19)}+0000`

/** A fixed wobble in [0.8, 1.0] per (campaign, day), so a figure never moves between reads. */
function wobble(id: string, day: number): number {
  let h = 2166136261
  for (const ch of `${id}:${day}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return 0.8 + ((h >>> 0) % 2001) / 10_000
}

interface DayFigures {
  spendMinor: number
  impressions: number
  clicks: number
  purchases: number
}

/** One campaign's delivery on the day `daysAgo` before the anchor (zero outside its run). */
function deliveredOn(c: Campaign, daysAgo: number): DayFigures {
  const running =
    daysAgo <= c.startedDaysAgo && (c.stoppedDaysAgo === null || daysAgo > c.stoppedDaysAgo)
  if (!running) return { spendMinor: 0, impressions: 0, clicks: 0, purchases: 0 }
  const runDays = c.startedDaysAgo - (c.stoppedDaysAgo ?? 0)
  const budget = c.dailyBudget ?? Math.round((c.lifetimeBudget ?? 0) / Math.max(runDays, 1))
  const spendMinor = Math.round(budget * wobble(c.id, daysAgo))
  const impressions = Math.round((spendMinor / c.cpmMinor) * 1000)
  const clicks = Math.round((impressions * c.ctrBp) / 10_000)
  const purchases = Math.round((clicks * c.purchasesPerThousandClicks) / 1000)
  return { spendMinor, impressions, clicks, purchases }
}

function sum(rows: DayFigures[]): DayFigures {
  return rows.reduce(
    (a, r) => ({
      spendMinor: a.spendMinor + r.spendMinor,
      impressions: a.impressions + r.impressions,
      clicks: a.clicks + r.clicks,
      purchases: a.purchases + r.purchases,
    }),
    { spendMinor: 0, impressions: 0, clicks: 0, purchases: 0 },
  )
}

function insightRow(f: DayFigures, from: Date, to: Date, extra: Record<string, string>) {
  const spend = f.spendMinor / 100
  return {
    ...extra,
    spend: spend.toFixed(2),
    impressions: String(f.impressions),
    reach: String(Math.round(f.impressions * 0.62)),
    clicks: String(f.clicks),
    ctr: f.impressions ? ((f.clicks / f.impressions) * 100).toFixed(4) : "0",
    cpc: f.clicks ? (spend / f.clicks).toFixed(4) : "0",
    cpm: f.impressions ? ((spend / f.impressions) * 1000).toFixed(4) : "0",
    actions: f.purchases ? [{ action_type: "purchase", value: String(f.purchases) }] : [],
    action_values: f.purchases
      ? [{ action_type: "purchase", value: (f.purchases * 389).toFixed(2) }]
      : [],
    date_start: civil(from),
    date_stop: civil(to),
  }
}

const PRESET_DAYS: Record<string, [number, number]> = {
  today: [0, 0],
  yesterday: [1, 1],
  last_3d: [3, 1],
  last_7d: [7, 1],
  last_14d: [14, 1],
  last_28d: [28, 1],
  last_30d: [30, 1],
  last_90d: [90, 1],
  maximum: [90, 0],
}

/** The days (as days before the anchor, oldest first) a query's window covers. */
function windowOf(params: URLSearchParams, anchor: Date): number[] {
  const range = params.get("time_range")
  let from = 30
  let to = 1
  if (range) {
    try {
      const r = JSON.parse(range) as { since?: string; until?: string }
      const back = (s: string | undefined, d: number) =>
        s ? Math.max(0, Math.round((anchor.getTime() - Date.parse(`${s}T12:00:00Z`)) / DAY_MS)) : d
      from = back(r.since, 30)
      to = back(r.until, 0)
    } catch {
      // A malformed range reads as the default window, as Graph's own default.
    }
  } else {
    const preset = PRESET_DAYS[params.get("date_preset") ?? ""]
    if (preset) [from, to] = preset
  }
  const days: number[] = []
  for (let d = Math.min(from, 365); d >= to; d--) days.push(d)
  return days
}

/** The campaigns a query is about: a `campaign.id EQUAL` filter, or all of them. */
function campaignsFiltered(params: URLSearchParams, scope: readonly Campaign[]): Campaign[] {
  const raw = params.get("filtering")
  if (!raw) return [...scope]
  try {
    const filters = JSON.parse(raw) as Array<{ field?: string; operator?: string; value?: unknown }>
    const byId = filters.find((f) => f.field === "campaign.id")
    if (byId) {
      const ids = Array.isArray(byId.value) ? byId.value.map(String) : [String(byId.value)]
      return scope.filter((c) => ids.includes(c.id))
    }
  } catch {
    // Unreadable filtering: Graph answers the unfiltered edge.
  }
  return [...scope]
}

function insights(params: URLSearchParams, anchor: Date, scope: readonly Campaign[]) {
  const days = windowOf(params, anchor)
  const at = (d: number) => new Date(anchor.getTime() - d * DAY_MS)
  const level = params.get("level") ?? "account"
  const daily = params.get("time_increment") === "1"
  const campaigns = campaignsFiltered(params, scope)
  const first = days[0] ?? 0
  const last = days[days.length - 1] ?? 0
  const rows: unknown[] = []
  const perCampaign = level !== "account"
  const groups: Array<{ extra: Record<string, string>; of: Campaign[] }> = perCampaign
    ? campaigns.map((c) => ({ extra: { campaign_id: c.id, campaign_name: c.name }, of: [c] }))
    : [{ extra: { account_id: DEMO_META_AD_ACCOUNT.replace(/^act_/, "") }, of: campaigns }]
  for (const g of groups) {
    if (daily) {
      for (const d of days) {
        rows.push(insightRow(sum(g.of.map((c) => deliveredOn(c, d))), at(d), at(d), g.extra))
      }
    } else {
      const f = sum(days.flatMap((d) => g.of.map((c) => deliveredOn(c, d))))
      if (perCampaign && f.impressions === 0) continue
      rows.push(insightRow(f, at(first), at(last), g.extra))
    }
  }
  return rows
}

function campaignShape(c: Campaign, anchor: Date) {
  const stopped = c.stoppedDaysAgo !== null
  return {
    id: c.id,
    name: c.name,
    status: c.status,
    effective_status: c.status,
    configured_status: c.status,
    objective: c.objective,
    ...(c.dailyBudget !== null ? { daily_budget: String(c.dailyBudget) } : {}),
    ...(c.lifetimeBudget !== null ? { lifetime_budget: String(c.lifetimeBudget) } : {}),
    buying_type: "AUCTION",
    created_time: graphTime(new Date(anchor.getTime() - (c.startedDaysAgo + 1) * DAY_MS)),
    start_time: graphTime(new Date(anchor.getTime() - c.startedDaysAgo * DAY_MS)),
    ...(stopped
      ? { updated_time: graphTime(new Date(anchor.getTime() - (c.stoppedDaysAgo ?? 0) * DAY_MS)) }
      : {}),
  }
}

function adsetShape(c: Campaign, s: Campaign["adsets"][number]) {
  return {
    id: s.id,
    name: s.name,
    campaign_id: c.id,
    status: c.status,
    effective_status: c.status === "ACTIVE" ? "ACTIVE" : "CAMPAIGN_PAUSED",
    optimization_goal: c.objective === "OUTCOME_SALES" ? "OFFSITE_CONVERSIONS" : "REACH",
    billing_event: "IMPRESSIONS",
    targeting: { description: s.audience },
  }
}

function adShape(c: Campaign, s: Campaign["adsets"][number], a: { id: string; name: string }) {
  return {
    id: a.id,
    name: a.name,
    adset_id: s.id,
    campaign_id: c.id,
    status: c.status,
    effective_status: c.status === "ACTIVE" ? "ACTIVE" : "CAMPAIGN_PAUSED",
    creative: { id: `${a.id}9` },
  }
}

const allAdsets = () => CAMPAIGNS.flatMap((c) => c.adsets.map((s) => ({ c, s })))
const allAds = () => allAdsets().flatMap(({ c, s }) => s.ads.map((a) => ({ c, s, a })))

/** The report run id an async insights request gets back: its own query, so no state is kept. */
const RUN_PREFIX = "9900"
function runIdOf(query: string): string {
  return `${RUN_PREFIX}${Buffer.from(query, "utf8").toString("hex")}`
}
function queryOfRun(id: string): URLSearchParams | null {
  if (!id.startsWith(RUN_PREFIX) || !/^[0-9a-f]+$/.test(id)) return null
  try {
    return new URLSearchParams(Buffer.from(id.slice(RUN_PREFIX.length), "hex").toString("utf8"))
  } catch {
    return null
  }
}

/** Answer one Graph request of the world's ads account. */
export async function answerDemoMeta(request: {
  orgId: string
  url: string
  method: string
  body?: string
}): Promise<Response> {
  const anchor = (await demoMetaAnchorOf(request.orgId)) ?? null
  if (!anchor) {
    return graphError(400, 190, "This Meta connection is a demo stand-in with no history.")
  }
  const url = new URL(request.url)
  // `/v25.0/act_1/campaigns` -> ["act_1", "campaigns"]
  const parts = url.pathname.split("/").filter((p) => p !== "" && !/^v\d+\.\d+$/.test(p))
  const method = request.method.toUpperCase()
  const [head = "", edge] = parts

  if (method === "POST" && head === DEMO_META_AD_ACCOUNT && edge === "insights") {
    const body = new URLSearchParams(request.body ?? "")
    body.delete("async")
    return json(200, { report_run_id: runIdOf(body.toString()) })
  }
  if (method !== "GET") {
    return graphError(
      403,
      10,
      "This Meta connection is a demo stand-in: nothing is created, changed or spent, and nothing was sent to Meta.",
    )
  }

  const page = (data: unknown[]) => json(200, { data })
  const q = url.searchParams

  if (head === "me" && edge === "accounts") {
    return page([
      { id: DEMO_META_PAGE_ID, name: "Resonant Audio Labs", category: "Audio equipment" },
    ])
  }
  if (head === DEMO_META_AD_ACCOUNT) {
    switch (edge) {
      case undefined:
        return json(200, {
          id: DEMO_META_AD_ACCOUNT,
          name: "Resonant Audio Labs",
          currency: "EUR",
          timezone_name: "Europe/Paris",
          spend_cap: "0",
          account_status: 1,
          adspixels: { data: [{ id: "556677889900", name: "Resonant store pixel" }] },
        })
      case "campaigns":
        return page(CAMPAIGNS.map((c) => campaignShape(c, anchor)))
      case "adsets":
        return page(allAdsets().map(({ c, s }) => adsetShape(c, s)))
      case "ads":
        return page(allAds().map(({ c, s, a }) => adShape(c, s, a)))
      case "insights":
        return page(insights(q, anchor, CAMPAIGNS))
      case "customaudiences":
      case "adimages":
      case "advideos":
        return page([])
      default:
        return unsupported(url.pathname)
    }
  }

  const run = queryOfRun(head)
  if (run) {
    if (edge === undefined) {
      return json(200, { id: head, async_status: "Job Completed", async_percent_completion: 100 })
    }
    if (edge === "insights") return page(insights(run, anchor, CAMPAIGNS))
    return unsupported(url.pathname)
  }

  const campaign = CAMPAIGNS.find((c) => c.id === head)
  if (campaign) {
    if (edge === undefined) return json(200, campaignShape(campaign, anchor))
    if (edge === "adsets") return page(campaign.adsets.map((s) => adsetShape(campaign, s)))
    if (edge === "ads") {
      return page(campaign.adsets.flatMap((s) => s.ads.map((a) => adShape(campaign, s, a))))
    }
    if (edge === "insights") return page(insights(q, anchor, [campaign]))
    return unsupported(url.pathname)
  }
  const adset = allAdsets().find(({ s }) => s.id === head)
  if (adset) {
    if (edge === undefined) return json(200, adsetShape(adset.c, adset.s))
    if (edge === "ads") return page(adset.s.ads.map((a) => adShape(adset.c, adset.s, a)))
    if (edge === "insights") return page(insights(q, anchor, [adset.c]))
    return unsupported(url.pathname)
  }
  const ad = allAds().find(({ a }) => a.id === head)
  if (ad && edge === undefined) return json(200, adShape(ad.c, ad.s, ad.a))
  return unsupported(url.pathname)
}
