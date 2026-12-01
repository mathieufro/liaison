// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The signing link's decide with an `Idempotency-Key` (lib/client-request-key.ts): an
// app that lost the answer to a signature asks again and is told the state, not refused
// as already decided; the link is signed once; a refusal is never cached.
import { describe, expect, it } from "bun:test"
import { eq } from "drizzle-orm"
import { withSystemDb } from "~/db/privileged"
import { clientRequestKeys } from "~/db/schema/kernel"
import {
  actionRow,
  call,
  mintTo,
  nextIp,
  proofFor,
  useClientActionWorld,
} from "../../../test-support/client-actions-kit"

const kit = useClientActionWorld("decideidem")

describe("decide with an Idempotency-Key", () => {
  it("sent again after a lost answer: the first state, signed once, no copy address kept", async () => {
    const { id, token } = await mintTo(kit)
    const ip = nextIp()
    const proof = await proofFor(kit, token, ip)
    const key = crypto.randomUUID()
    const h = { "x-bun-socket-ip": ip, "Idempotency-Key": key }
    const body = { t: token, proof, decision: "sign", typed_name: kit.w.clientA.name }
    const first = await call("decide", body, h)
    expect(first.status).toBe(200)
    const firstBody = (await first.json()) as { state: string }
    const signedAt = (await actionRow(id)).decided_at

    const again = await call("decide", body, h)
    expect(again.status).toBe(200)
    expect(again.headers.get("Idempotent-Replay")).toBe("true")
    expect(again.headers.get("cache-control")).toBe("no-store")
    expect(await again.json()).toEqual({ state: firstBody.state })
    expect((await actionRow(id)).decided_at).toEqual(signedAt)

    const [row] = await withSystemDb("t40a-decide-key", (db) =>
      db.select().from(clientRequestKeys).where(eq(clientRequestKeys.clientKey, key)),
    )
    expect(row?.userId).toBeNull()
    expect(row?.subject.startsWith("link:")).toBe(true)
    // Neither the token nor the masked copy address is kept.
    expect(JSON.stringify(row)).not.toContain(token)
    expect(JSON.stringify(row?.replay)).not.toContain("@")

    // Without the key the same request is refused as decided, as before.
    const plain = await call("decide", body, { "x-bun-socket-ip": ip })
    expect(plain.status).not.toBe(200)
  }, 120_000)

  it("a refused decide frees the key (no-store), and the corrected one signs", async () => {
    const { id, token } = await mintTo(kit)
    const ip = nextIp()
    const proof = await proofFor(kit, token, ip)
    const key = crypto.randomUUID()
    const h = { "x-bun-socket-ip": ip, "Idempotency-Key": key }
    const wrong = await call(
      "decide",
      { t: token, proof, decision: "sign", typed_name: "Someone Else" },
      h,
    )
    expect(wrong.status).toBe(422)
    const conflict = await call(
      "decide",
      { t: token, proof, decision: "sign", typed_name: kit.w.clientA.name },
      h,
    )
    // The refused body freed the key, so the corrected one runs under it.
    expect(conflict.status).toBe(200)
    expect((await actionRow(id)).decision).toBe("signed")
    const bad = await call(
      "decide",
      { t: token, proof, decision: "sign", typed_name: kit.w.clientA.name },
      { "x-bun-socket-ip": ip, "Idempotency-Key": "not-a-key" },
    )
    expect(bad.status).toBe(400)
    expect(bad.headers.get("cache-control")).toBe("no-store")
  }, 120_000)
})
