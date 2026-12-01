// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "vitest"
import { extractMessageFileRefs, relayTokenFileId } from "./message-file-refs"

const FILE = "0b6f2c1e-3a4d-4c5e-8f90-123456789abc"
const OTHER = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d"

function b64url(value: string): string {
  return btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}
function token(payload: Record<string, unknown>): string {
  return `${b64url('{"alg":"HS256"}')}.${b64url(JSON.stringify(payload))}.c2lnbmF0dXJl`
}

const ORIGINS = new Set(["https://app.example.test"])
const relay = (id: string, host = "https://app.example.test") =>
  `${host}/api/file-relay-dl/${token({ orgId: "o", fileId: id, exp: 1 })}`

describe("relayTokenFileId", () => {
  it("reads the fileId claim without verifying anything", () => {
    expect(relayTokenFileId(token({ fileId: FILE }))).toBe(FILE)
  })
  it("refuses a payload whose fileId is not a uuid, or no payload at all", () => {
    expect(relayTokenFileId(token({ fileId: "../etc" }))).toBeNull()
    expect(relayTokenFileId(token({ id: FILE }))).toBeNull()
    expect(relayTokenFileId("not-a-token")).toBeNull()
    expect(relayTokenFileId("a.!!!.c")).toBeNull()
  })
})

describe("extractMessageFileRefs", () => {
  it("turns a markdown relay link into a chip and keeps its label in the text", () => {
    const out = extractMessageFileRefs(`Here it is: [invoice.pdf](${relay(FILE)}).`, ORIGINS)
    expect(out.files).toEqual([{ id: FILE, label: "invoice.pdf" }])
    expect(out.content).toBe("Here it is: invoice.pdf.")
  })

  it("removes a bare or angle-bracketed relay link and keeps the file", () => {
    const out = extractMessageFileRefs(`Download: ${relay(FILE)}\nAlso <${relay(OTHER)}>`, ORIGINS)
    expect(out.files.map((f) => f.id)).toEqual([FILE, OTHER])
    expect(out.content).not.toContain("file-relay-dl")
  })

  it("accepts a relative relay link and a kernel:file reference", () => {
    const rel = `/api/file-relay-dl/${token({ fileId: FILE })}`
    const out = extractMessageFileRefs(
      `[a](${rel}) and [b.png](kernel:file:${OTHER.toUpperCase()})`,
      ORIGINS,
    )
    expect(out.files).toEqual([
      { id: FILE, label: "a" },
      { id: OTHER, label: "b.png" },
    ])
    expect(out.content).toBe("a and b.png")
  })

  it("leaves a relay link of another host untouched", () => {
    const foreign = relay(FILE, "https://elsewhere.example.test")
    const text = `[x](${foreign})`
    expect(extractMessageFileRefs(text, ORIGINS)).toEqual({ content: text, files: [] })
  })

  it("leaves a link whose token names no file untouched", () => {
    const bad = `https://app.example.test/api/file-relay-dl/${token({ fileId: 42 })}`
    const text = `[x](${bad})`
    expect(extractMessageFileRefs(text, ORIGINS)).toEqual({ content: text, files: [] })
  })

  it("names each file once", () => {
    const out = extractMessageFileRefs(`[a](${relay(FILE)}) [b](${relay(FILE)})`, ORIGINS)
    expect(out.files).toHaveLength(1)
  })

  it("passes ordinary text through", () => {
    const text = "See [docs](https://example.test/docs) and /api/files/x"
    expect(extractMessageFileRefs(text, ORIGINS)).toEqual({ content: text, files: [] })
  })
})
