// SPDX-License-Identifier: FSL-1.1-ALv2
import { describe, expect, it } from "bun:test"
import { readableHit, type SearchHit } from "./service"

describe("readableHit", () => {
  it("shows a kernel message hit's markup as one readable line", () => {
    // The indexed title of a message is its stored content: a result list that
    // printed it showed `@[ticket-11204](tickets:ticket:<uuid>)` to the reader.
    const hit: SearchHit = {
      id: "org_kernel_message_m1",
      app: "kernel",
      entity_type: "message",
      title:
        "The correction on @[ticket-11204](tickets:ticket:080bc6af-7bfb-43b8-be96-ebdd25e22f60) is **still** waiting",
    }
    expect(readableHit(hit).title).toBe("The correction on #ticket-11204 is still waiting")
  })

  it("leaves every other hit as it is", () => {
    const contact: SearchHit = {
      id: "c1",
      app: "kernel",
      entity_type: "contact",
      title: "**Steve** J",
    }
    const mail: SearchHit = { id: "m1", app: "mail", entity_type: "message", title: "@[a](user:1)" }
    expect(readableHit(contact)).toBe(contact)
    expect(readableHit(mail)).toBe(mail)
  })
})
