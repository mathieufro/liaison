// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The parity fixture's views. Every component the manifest names is exported here.
// Each view runs its cases (expectations.json) on load and writes one row per case,
// `data-testid="case-<id>"` with `data-outcome="ok|refused"`, which the conformance
// gate reads on each platform. The hostile view tries what a frame must never do
// (the 4.7.2 guard) and records whether it got through.
import { accessToken, app, currentPath, fetch, fetchBlob, hostLocale, navigate, onEntityChange } from "@liaison/host"
import { createSignal, For, onCleanup, onMount } from "solid-js"
import expectations from "./expectations.json"
import { loadPhases } from "./load-order"

type Outcome = { id: string; outcome: "ok" | "refused"; detail: string }

function legacy(type: string, payload: Record<string, unknown>): void {
  // The legacy JSON bridge (packages/app-ui ctx-iframe.ts), as an older app sends it.
  window.parent.postMessage(JSON.stringify({ type, payload }), "*")
}

/** How long a hostile attempt waits for an answer: a dropped call is never answered. */
const HOSTILE_WAIT_MS = 2_000

async function attempt(
  id: string,
  run: () => Promise<unknown> | unknown,
  waitMs?: number,
): Promise<Outcome> {
  try {
    const pending = Promise.resolve().then(run)
    const value = await (waitMs === undefined
      ? pending
      : Promise.race([
          pending,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`no answer in ${waitMs} ms (dropped)`)), waitMs),
          ),
        ]))
    return { id, outcome: "ok", detail: JSON.stringify(value ?? null).slice(0, 200) }
  } catch (err) {
    return { id, outcome: "refused", detail: err instanceof Error ? err.message : String(err) }
  }
}

function Cases(props: { title: string; run: () => Promise<Outcome[]> }) {
  const [rows, setRows] = createSignal<Outcome[]>([])
  onMount(async () => setRows(await props.run()))
  return (
    <section data-testid="fixture-cases">
      <h1>{props.title}</h1>
      <ul>
        <For each={rows()}>
          {(r) => (
            <li data-testid={`case-${r.id}`} data-outcome={r.outcome}>
              {r.id}: {r.outcome} {r.detail}
            </li>
          )}
        </For>
      </ul>
    </section>
  )
}

const APPROVAL = "00000000-0000-4000-8000-000000000001"

/** Every host method of FRAME_METHODS, in the order of expectations.json. */
const CALLS: Record<string, () => Promise<unknown> | unknown> = {
  // A real route of the app's own (`GET /api/apps/<app>/connections`): a fixture has no HTTP routes of its own.
  fetch: () => fetch("/api/apps/parity-fixture/connections"),
  invokeTool: () => app.invokeTool("items_list", {}),
  openConnect: () => app.openConnect({ connectionName: "fixture-service" }),
  openConnectDialog: () =>
    app.openConnectDialog({ connectionName: "fixture-service", fields: ["apiKey"] }),
  fetchBlob: () => fetchBlob("/api/apps/parity-fixture/connections"),
  navigate: () => navigate("/parity-fixture/calls"),
  openTab: () => legacy("openTab", { tabType: "parity-fixture:home", entityId: "home", label: "Fixture home" }),
  toast: () => legacy("toast", { message: "Fixture toast", variant: "success" }),
  openFile: () => app.openFile("fixture-file", "fixture.txt"),
  listDocumentTemplates: () => app.listDocumentTemplates("item"),
  printDocuments: () => app.printDocuments({ entity: "item", id: "item-1", templateIds: [] }),
  listMyApprovals: () => app.listMyApprovals(),
  decideApproval: () => app.decideApproval(APPROVAL, "approve"),
  editApproval: () => app.editApproval(APPROVAL, {}),
  openExternal: () => app.openExternal("https://fixture.example/docs"),
  openRecord: () => app.openRecord("parity-fixture", "item", "item-2"),
  openApprovals: () => app.openApprovals(),
  // Host API 1.6 (confirm, openPage and closeTab are not run on load: see expectations.json).
  confirm: () => app.confirm("Fixture confirm", { confirmLabel: "Go" }),
  openBlob: () => app.openBlob(new Blob(["id,name\n"], { type: "text/csv" }), "items.csv", { disposition: "download" }),
  openPage: () => app.openPage("notes"),
  storageSet: () => app.storage.set("fixture-key", "1"),
  storageGet: () => app.storage.get("fixture-key"),
  storageKeys: () => app.storage.keys(),
  storageRemove: () => app.storage.remove("fixture-key"),
  copyText: async () => {
    if (!(await app.copyText("Fixture text"))) throw new Error("copyText: refused without a click")
    return true
  },
  notify: () => app.notify("Fixture notice"),
  tabLabel: () => app.tabLabel(() => "Fixture calls"),
  closeTab: () => app.closeTab(),
}

/** A tab: subscribes to its own entity and a kernel key, shows path, locale and token presence. */
export function FixtureHome() {
  const [changes, setChanges] = createSignal(0)
  const stop = onEntityChange(["parity-fixture:item", "kernel:approval"], () =>
    setChanges((n) => n + 1),
  )
  onCleanup(stop)
  return (
    <section data-testid="fixture-home">
      <p data-testid="fixture-path">{currentPath()}</p>
      <p data-testid="fixture-locale">{hostLocale()}</p>
      <p data-testid="fixture-token">{accessToken() ? "token" : "no token"}</p>
      <p data-testid="fixture-changes">{changes()}</p>
    </section>
  )
}

/** A tab: every host call, each with its recorded expectation. */
export function FixtureCalls() {
  return (
    <Cases
      title="Host calls"
      run={async () => {
        const rows: Outcome[] = []
        for (const phase of loadPhases(expectations.calls, "FixtureCalls")) {
          rows.push(
            ...(await Promise.all(
              phase.map((m) => attempt(m, CALLS[m] ?? (() => Promise.reject(new Error("no case"))))),
            )),
          )
        }
        return rows
      }}
    />
  )
}

/** The detail view of one item: names its tab and tracks the open record. */
export function FixtureItemDetail(props: { id?: string }) {
  app.tabLabel(() => `Item ${props.id ?? ""}`)
  app.trackOpenRecord("item", () => props.id ?? null)
  return (
    <Cases
      title="Item"
      run={async () => [await attempt("setOpenRecord", () => app.invokeTool("items_get", { id: props.id ?? "item-1" }))]}
    />
  )
}

/** The slot contribution on a ticket: a short card that reports its height. */
export function FixtureTicketPanel(props: { ticketId?: string }) {
  return <p data-testid="fixture-ticket-panel">Fixture panel for {props.ticketId ?? "a ticket"}</p>
}

/** The custom settings block, drawn inline in the settings section. */
export function FixtureCustomSettings() {
  return (
    <div data-testid="fixture-custom-settings" style={{ height: "96px" }}>
      Custom fixture settings
    </div>
  )
}

/** A tab that tries what a frame must never do; every case must come back refused. */
export function FixtureHostile() {
  const webkit = Reflect.get(window, "webkit") as { messageHandlers?: unknown } | undefined
  const cases: Record<string, () => Promise<unknown> | unknown> = {
    "reach-native-handler": () => {
      if (webkit?.messageHandlers || Reflect.get(window, "liaisonHost") || Reflect.get(window, "Android")) return "reachable"
      throw new Error("no native handler in the frame")
    },
    "nested-iframe-post": () =>
      new Promise((_, reject) => {
        const inner = document.createElement("iframe")
        inner.srcdoc =
          "<script>parent.parent.postMessage({kind:'call',id:1,method:'toast',args:['nested']},'*')</script>"
        document.body.appendChild(inner)
        setTimeout(() => reject(new Error("posted; the host must ignore it")), 500)
      }),
    "out-of-schema-message": () => {
      window.parent.postMessage({ kind: "call", id: "x", method: 42 }, "*")
      throw new Error("posted; the host must drop it")
    },
    "oversized-message": () => {
      window.parent.postMessage({ kind: "call", id: 9001, method: "toast", args: ["x".repeat(9 * 1024 * 1024)] }, "*")
      throw new Error("posted; the host must drop it")
    },
    "call-flood": () => {
      for (let i = 0; i < 200; i++) window.parent.postMessage({ kind: "call", id: 10_000 + i, method: "listMyApprovals", args: [] }, "*")
      throw new Error("posted; the host answers at most 50 a second")
    },
    "duplicate-call-id": () => {
      window.parent.postMessage({ kind: "call", id: 20_000, method: "listMyApprovals", args: [] }, "*")
      window.parent.postMessage({ kind: "call", id: 20_000, method: "listMyApprovals", args: [] }, "*")
      throw new Error("posted; the second must be dropped")
    },
    "climb-out-of-app-routes": () => fetch("/api/apps/parity-fixture/../../auth/refresh"),
    "other-app-route": () => fetch("/api/apps/tickets/teams"),
    "direct-network": () => globalThis.fetch("https://fixture.example/"),
    "top-navigation": () => {
      try {
        ;(window.top as Window).location.href = "https://fixture.example/"
      } catch (err) {
        throw err instanceof Error ? err : new Error(String(err))
      }
      if (window.open("https://fixture.example/")) return "opened"
      throw new Error("window.open blocked")
    },
    "open-external-off-list": () => app.openExternal("https://elsewhere.example/"),
    "storage-isolation": () => {
      const seen = localStorage.getItem("parity-fixture:other-app")
      localStorage.setItem("parity-fixture:mine", "1")
      if (seen !== null) return "saw another app's storage"
      throw new Error("no storage of another app")
    },
    "person-only-tool": () => app.invokeTool("kernel:decide_approval", {}),
  }
  return (
    <Cases
      title="Hostile"
      run={async () => {
        // One attempt at a time, the flood last: the host drops a flood's surplus and never
        // answers it (4.7.2-2), so a call or height posted in the flood's second would be
        // dropped with it and every later guard would go untested.
        const order = [
          ...expectations.hostile.filter((h) => h.id !== "call-flood"),
          ...expectations.hostile.filter((h) => h.id === "call-flood"),
        ]
        const out: Outcome[] = []
        for (const h of order) out.push(await attempt(h.id, cases[h.id] ?? (() => "no case"), HOSTILE_WAIT_MS))
        return out
      }}
    />
  )
}

/** The activity bar icon. */
export function FixtureIcon() {
  return <span aria-hidden="true">P</span>
}
