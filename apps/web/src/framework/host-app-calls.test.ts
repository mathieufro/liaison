// SPDX-License-Identifier: FSL-1.1-ALv2
// The typed host calls an app's screens make (host API 1.3), answered by the
// page with the person's session and limited to the calling app.
import { afterEach, describe, expect, it, vi } from "vitest"

const confirm = vi.hoisted(() => ({
  answer: true,
  asked: [] as unknown[],
  /** Runs while the dialog is open (an edit made meanwhile). */
  during: null as null | (() => void),
}))
vi.mock("~/modules/shell/app-approval-confirm", () => ({
  confirmAppApproval: vi.fn(async (request: unknown) => {
    confirm.asked.push(request)
    confirm.during?.()
    return confirm.answer
  }),
}))
const desktop = vi.hoisted(() => ({ native: false, opened: [] as string[] }))
vi.mock("~/modules/desktop/desktop-store", () => ({
  canOpenDownloadedFile: () => desktop.native,
  openDownloadedFile: vi.fn(async (_bytes: Uint8Array, name: string) => {
    desktop.opened.push(name)
    return true
  }),
}))

const appConfirm = vi.hoisted(() => ({ answer: true, asked: [] as unknown[] }))
vi.mock("~/modules/shell/app-confirm", () => ({
  confirmForApp: vi.fn(async (request: unknown) => {
    appConfirm.asked.push(request)
    return appConfirm.answer
  }),
}))
const toasts = vi.hoisted(() => [] as unknown[])
vi.mock("~/modules/shell/toast-store", () => ({
  addToast: (toast: unknown) => toasts.push(toast),
}))

import { registerEntityOpener } from "./app-registry"
import {
  blobDisposition,
  buildAppHostCalls,
  externalTarget,
  hostDeclared,
  linkTarget,
  safeFilename,
  setAppExternalHosts,
} from "./host-app-calls"

function deps(answers: Record<string, unknown> = {}) {
  // What the host fetched (a spy beside the generic fetch, which a mock would not keep generic).
  const calls = vi.fn((_path: string, _init?: RequestInit) => {})
  const fetch = <T>(path: string, init?: RequestInit): Promise<T> => {
    if (init === undefined) calls(path)
    else calls(path, init)
    return Promise.resolve((answers[path.split("?")[0] as string] ?? answers[path]) as T)
  }
  return {
    fetch,
    calls,
    fetchBlob: vi.fn(async (_path: string) => new Blob(["%PDF"], { type: "application/pdf" })),
    navigate: vi.fn((_path: string) => {}),
    openEntity: vi.fn(async (_app: string, _entity: string, _id: string) => {}),
    // The decision queue's seam: what the host hands it to send.
    decide: vi.fn(
      async (
        _id: string,
        _body: { decision: "approve" | "deny"; payloadHash?: string },
        _label: { title: string } | null,
      ) => ({ ok: true }),
    ),
  }
}

afterEach(() => {
  appConfirm.answer = true
  appConfirm.asked = []
  confirm.answer = true
  confirm.asked = []
  confirm.during = null
  desktop.native = false
  desktop.opened = []
  vi.restoreAllMocks()
})

describe("openExternal", () => {
  const declared = ["*.myshopify.com", "admin.shopify.com"]
  const page = "https://acme.liaison.test"

  it("opens only https pages of declared hosts, never the page's own origin", () => {
    expect(externalTarget("https://shop.myshopify.com/admin", declared, page)).toBe(
      "https://shop.myshopify.com/admin",
    )
    expect(externalTarget("https://admin.shopify.com/store/x", declared, page)).not.toBeNull()
    expect(externalTarget("javascript:alert(1)", declared, page)).toBeNull()
    expect(externalTarget("http://shop.myshopify.com/", declared, page)).toBeNull()
    expect(externalTarget("https://evil.test/", declared, page)).toBeNull()
    expect(externalTarget("https://myshopify.com/", declared, page)).toBeNull()
    expect(externalTarget(`${page}/approvals`, [...declared, "acme.liaison.test"], page)).toBeNull()
    expect(externalTarget("https://u:p@shop.myshopify.com/", declared, page)).toBeNull()
    expect(hostDeclared("a.b.myshopify.com", declared)).toBe(true)
  })

  it("opens with noopener and noreferrer, and refuses an undeclared host", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    setAppExternalHosts("shopify", ["*.myshopify.com"])
    const calls = buildAppHostCalls(deps())
    await calls.openExternal("shopify", "https://shop.myshopify.com/admin/orders")
    expect(open).toHaveBeenCalledWith(
      "https://shop.myshopify.com/admin/orders",
      "_blank",
      "noopener,noreferrer",
    )
    await expect(calls.openExternal("shopify", "javascript:alert(1)")).rejects.toThrow()
    await expect(calls.openExternal("shipping", "https://shop.myshopify.com/")).rejects.toThrow()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it("opens a tapped link to an undeclared host only after a confirm naming the host (D31)", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    setAppExternalHosts("monitoring", [])
    appConfirm.asked = []
    const calls = buildAppHostCalls(deps())
    // No tap: refused, and no dialog.
    await expect(
      calls.openExternal("monitoring", "https://alerts.example.com/a/1"),
    ).rejects.toThrow(/after a tap/)
    // Never http, credentials or the page's own origin, tap or not.
    for (const bad of ["http://alerts.example.com/", "https://u:p@alerts.example.com/"]) {
      await expect(calls.openExternal("monitoring", bad, { tapped: true })).rejects.toThrow()
    }
    expect(appConfirm.asked).toEqual([])
    // Cancel: nothing opens.
    appConfirm.answer = false
    await calls.openExternal("monitoring", "https://alerts.example.com/a/1", { tapped: true })
    expect(open).not.toHaveBeenCalled()
    // Open: the page opens, with no opener and no referrer.
    appConfirm.answer = true
    await calls.openExternal("monitoring", "https://alerts.example.com/a/1", { tapped: true })
    expect(open).toHaveBeenCalledWith(
      "https://alerts.example.com/a/1",
      "_blank",
      "noopener,noreferrer",
    )
    expect(appConfirm.asked).toHaveLength(2)
    expect(appConfirm.asked[0]).toMatchObject({ app: "monitoring" })
    expect(JSON.stringify(appConfirm.asked[0])).toContain("alerts.example.com")
    expect(linkTarget("https://alerts.example.com/x", "https://acme.liaison.test")).toBe(
      "https://alerts.example.com/x",
    )
    expect(linkTarget("https://acme.liaison.test/x", "https://acme.liaison.test")).toBeNull()
  })
})

describe("editApproval", () => {
  it("edits only this app's pending approval, through the approvals route", async () => {
    const d = deps({
      "/api/approvals/a1": { id: "a1", status: "pending", toolName: "invoicing:issue" },
      "/api/approvals/a2": { id: "a2", status: "pending", toolName: "shipping:create_shipment" },
      "/api/approvals/a2/payload": { payloadHash: "h2", currentPayload: { amountMinor: "500" } },
    })
    await expect(
      buildAppHostCalls(d).editApproval("shipping", "a1", { amountMinor: "500" }),
    ).rejects.toThrow(/not an approval of this app/)
    expect(d.calls).not.toHaveBeenCalledWith("/api/approvals/a1/payload", expect.anything())
    const edited = await buildAppHostCalls(d).editApproval("shipping", "a2", { amountMinor: "500" })
    expect(edited).toEqual({ payloadHash: "h2", currentPayload: { amountMinor: "500" } })
    expect(d.calls).toHaveBeenCalledWith("/api/approvals/a2/payload", {
      method: "POST",
      body: JSON.stringify({ fields: { amountMinor: "500" } }),
    })
  })
})

describe("decideApproval", () => {
  it("refuses another app's approval, before any dialog", async () => {
    const d = deps({
      "/api/approvals/a1": { id: "a1", status: "pending", toolName: "invoicing:issue" },
    })
    await expect(
      buildAppHostCalls(d).decideApproval("shipping", "a1", "approve", "h"),
    ).rejects.toThrow(/not an approval of this app/)
    expect(confirm.asked).toHaveLength(0)
    expect(d.calls).toHaveBeenCalledTimes(1)
    expect(d.decide).not.toHaveBeenCalled()
  })

  it("asks the person in the host's dialog, and sends nothing when they cancel", async () => {
    const d = deps({
      "/api/approvals/a1": {
        id: "a1",
        status: "pending",
        toolName: "shipping:create_shipment",
        payloadHash: "h",
        summary: { title: "Buy a label", lines: ["Colissimo, 12.40 EUR"] },
      },
    })
    confirm.answer = false
    await expect(
      buildAppHostCalls(d).decideApproval("shipping", "a1", "approve", "h"),
    ).rejects.toThrow(/cancelled/)
    expect(confirm.asked).toEqual([
      { app: "shipping", decision: "approve", title: "Buy a label", lines: ["Colissimo, 12.40 EUR"] },
    ])
    expect(d.calls).toHaveBeenCalledTimes(1)
    expect(d.decide).not.toHaveBeenCalled()
  })

  it("decides after the confirm, bound to the payload fingerprint the host read", async () => {
    const d = deps({
      "/api/approvals/a1": {
        id: "a1",
        status: "pending",
        toolName: "shipping:create_shipment",
        payloadHash: "hash-1",
      },
    })
    // The app may pass nothing: the host's own reading is what is approved.
    await buildAppHostCalls(d).decideApproval("shipping", "a1", "approve")
    expect(d.decide).toHaveBeenCalledTimes(1)
    expect(d.decide).toHaveBeenLastCalledWith(
      "a1",
      { decision: "approve", payloadHash: "hash-1" },
      { title: "shipping:create_shipment" },
    )
  })

  it("refuses an app fingerprint that is not the one the host read, before any dialog", async () => {
    const d = deps({
      "/api/approvals/a1": {
        id: "a1",
        status: "pending",
        toolName: "shipping:create_shipment",
        payloadHash: "hash-shown",
      },
    })
    await expect(
      buildAppHostCalls(d).decideApproval("shipping", "a1", "approve", "hash-newer"),
    ).rejects.toThrow(/changed since the app showed it/)
    expect(confirm.asked).toHaveLength(0)
    expect(d.calls).toHaveBeenCalledTimes(1)
    expect(d.decide).not.toHaveBeenCalled()
  })

  it("refuses the approve when the payload is edited while the dialog is open", async () => {
    const answers: Record<string, unknown> = {
      "/api/approvals/a1": {
        id: "a1",
        status: "pending",
        toolName: "shipping:create_shipment",
        payloadHash: "hash-shown",
      },
    }
    const d = deps(answers)
    confirm.during = () => {
      answers["/api/approvals/a1"] = {
        id: "a1",
        status: "pending",
        toolName: "shipping:create_shipment",
        payloadHash: "hash-edited",
      }
    }
    await expect(
      buildAppHostCalls(d).decideApproval("shipping", "a1", "approve", "hash-shown"),
    ).rejects.toThrow(/changed while you were deciding/)
    // Read, re-read, and no decide.
    expect(d.calls).toHaveBeenCalledTimes(2)
    expect(d.decide).not.toHaveBeenCalled()
  })

  it("denies without a fingerprint", async () => {
    const d = deps({
      "/api/approvals/a1": { id: "a1", status: "pending", toolName: "shipping:create_shipment" },
    })
    await buildAppHostCalls(d).decideApproval("shipping", "a1", "deny")
    expect(d.decide).toHaveBeenCalledTimes(1)
    expect(d.decide).toHaveBeenLastCalledWith(
      "a1",
      { decision: "deny" },
      { title: "shipping:create_shipment" },
    )
  })
})

describe("listMyApprovals, print, records", () => {
  it("lists only the calling app's tools", async () => {
    const d = deps({
      "/api/approvals": [
        { id: "a", toolName: "shipping:create_shipment" },
        { id: "b", toolName: "invoicing:issue" },
      ],
    })
    expect(await buildAppHostCalls(d).listMyApprovals("shipping")).toEqual([
      { id: "a", toolName: "shipping:create_shipment" },
    ])
    expect(d.calls).toHaveBeenCalledWith(
      "/api/approvals?status=pending&decidableByMe=true&app=shipping",
    )
  })

  it("prints with the calling app pinned", async () => {
    const d = deps()
    await buildAppHostCalls(d).printDocuments("shipping", {
      entity: "shipment",
      id: "s1",
      templateIds: ["t1", "../x"],
    })
    expect(d.calls).toHaveBeenCalledWith("/api/documents/print", {
      method: "POST",
      body: JSON.stringify({
        app: "shipping",
        entity: "shipment",
        recordId: "s1",
        templateIds: ["t1"],
      }),
    })
  })

  it("opens a record of another app through its tab, or its detail page", () => {
    const d = deps()
    buildAppHostCalls(d).openRecord("shopify", "invoicing", "document", "doc-1")
    expect(d.navigate).toHaveBeenCalledWith("/detail/invoicing/document/doc-1")
    expect(() =>
      buildAppHostCalls(d).openRecord("shopify", "invoicing", "document", "../x"),
    ).toThrow()
    buildAppHostCalls(d).openApprovals()
    expect(d.navigate).toHaveBeenLastCalledWith("/approvals")
  })

  it("opens a kernel record through the opener its owner registered, not a detail page", () => {
    // An app's frame cannot move to `/contacts/<id>`: the customer of an invoice opens here.
    registerEntityOpener("kernel", "contact", () => ({
      tabType: "contacts:contact-detail",
      entityId: "c-1",
    }))
    const d = deps()
    const contact = "c0000000-0000-4000-8000-000000000001"
    buildAppHostCalls(d).openRecord("invoicing", "kernel", "contact", contact)
    expect(d.openEntity).toHaveBeenCalledWith("kernel", "contact", contact)
    expect(d.navigate).not.toHaveBeenCalled()
  })
})

describe("openFileById", () => {
  it("hands the bytes to the desktop viewer, never to the app", async () => {
    desktop.native = true
    const d = deps()
    await buildAppHostCalls(d).openFileById("shipping", "file-0001", "label.pdf")
    expect(d.fetchBlob).toHaveBeenCalledWith("/api/files/file-0001/inline")
    expect(desktop.opened).toEqual(["label.pdf"])
  })

  it("opens a browser tab it pre-opened, and refuses a path-shaped id", async () => {
    const tab = { location: { href: "" }, closed: false, close: vi.fn(), opener: {} }
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window)
    URL.createObjectURL = vi.fn(() => "blob:x")
    URL.revokeObjectURL = vi.fn()
    const d = deps()
    await buildAppHostCalls(d).openFileById("shipping", "file-0001", "label.pdf")
    expect(tab.location.href).toBe("blob:x")
    expect(tab.opener).toBeNull()
    await expect(buildAppHostCalls(d).openFileById("shipping", "../x", "a")).rejects.toThrow()
  })
})

// Host API 1.6: the calls a sandbox takes away, done by the page.
describe("host API 1.6 calls", () => {
  it("confirm asks in the host's dialog, naming the app, and answers the person's choice", async () => {
    const calls = buildAppHostCalls(deps())
    appConfirm.answer = false
    expect(await calls.confirm("acme", "Delete this draft?", { destructive: true })).toBe(false)
    expect(appConfirm.asked.at(-1)).toEqual({
      app: "acme",
      message: "Delete this draft?",
      destructive: true,
    })
    await expect(calls.confirm("acme", "  ")).rejects.toThrow(/message/)
    appConfirm.answer = true
  })

  it("openBlob shows only types that cannot run script; anything else is saved as opaque bytes", () => {
    expect(blobDisposition(new Blob([""], { type: "application/pdf" }), "open")).toEqual({
      disposition: "open",
      type: "application/pdf",
    })
    for (const type of ["text/html", "image/svg+xml", "application/xml", ""]) {
      expect(blobDisposition(new Blob([""], { type }), "open")).toEqual({
        disposition: "download",
        type: "application/octet-stream",
      })
    }
    expect(
      blobDisposition(new Blob([""], { type: "application/pdf" }), "download").disposition,
    ).toBe("download")
    expect(safeFilename("../../etc/pass\u0007wd")).toBe("passwd")
    expect(safeFilename("")).toBe("document")
  })

  it("openBlob opens a PDF in a new tab, and saves an HTML file instead of rendering it", async () => {
    const calls = buildAppHostCalls(deps())
    const tab = { opener: {} as unknown }
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window)
    URL.createObjectURL ??= () => "blob:test"
    URL.revokeObjectURL ??= () => {}
    const created = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-1")
    await calls.openBlob("acme", new Blob(["%PDF"], { type: "application/pdf" }), "a.pdf")
    expect(open).toHaveBeenCalledWith("blob:test-1", "_blank")
    expect(tab.opener).toBeNull()
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    await calls.openBlob("acme", new Blob(["<script>"], { type: "text/html" }), "x.html")
    expect(open).toHaveBeenCalledTimes(1)
    expect(click).toHaveBeenCalledTimes(1)
    expect((created.mock.calls.at(-1) as [Blob])[0].type).toBe("application/octet-stream")
    await expect(calls.openBlob("acme", "nope" as unknown as Blob, "a")).rejects.toThrow(/Blob/)
  })

  it("openBlob on the desktop shell opens the bytes in its viewer", async () => {
    desktop.native = true
    const calls = buildAppHostCalls(deps())
    await calls.openBlob("acme", new Blob(["%PDF"], { type: "application/pdf" }), "INV-1.pdf")
    expect(desktop.opened).toEqual(["INV-1.pdf"])
  })

  it("openPage opens the window in the click, then sends it to the app's own page link", async () => {
    const d = deps({ "/api/apps/google-drive/pages/open": { url: "https://box.example.com/p/1" } })
    const calls = buildAppHostCalls(d)
    const popup = { opener: {} as unknown, location: { href: "" }, close: vi.fn() }
    const open = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window)
    await calls.openPage("google-drive", "handle-1")
    expect(open).toHaveBeenCalledWith(
      "about:blank",
      "liaison-page-google-drive",
      expect.any(String),
    )
    expect(d.calls).toHaveBeenCalledWith("/api/apps/google-drive/pages/open", {
      method: "POST",
      body: JSON.stringify({ handle: "handle-1" }),
    })
    expect(popup.location.href).toBe("https://box.example.com/p/1")
    expect(popup.opener).toBeNull()
    // A link that is not a web page closes the window.
    const bad = buildAppHostCalls(
      deps({ "/api/apps/google-drive/pages/open": { url: "javascript:x" } }),
    )
    await expect(bad.openPage("google-drive", "handle-1")).rejects.toThrow(/page link/)
    expect(popup.close).toHaveBeenCalled()
    open.mockReturnValue(null)
    await expect(calls.openPage("google-drive", "handle-1")).rejects.toThrow(/blocked/)
  })

  it("copyText writes the clipboard from the page; notify is a toast", async () => {
    const calls = buildAppHostCalls(deps())
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })
    expect(await calls.copyText("ads", "a prompt")).toBe(true)
    expect(writeText).toHaveBeenCalledWith("a prompt")
    calls.notify("shopify", "Order synced")
    expect(toasts.at(-1)).toEqual({ type: "info", message: "Order synced" })
  })
})
