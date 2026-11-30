// SPDX-License-Identifier: FSL-1.1-ALv2
import { afterEach, describe, expect, it } from "bun:test"
import { _setEdition } from "~/lib/edition"
import { assertCredentialHostsAllowed } from "~/modules/apps/connections/credential-hosts"

async function refusal(credentials: Record<string, string>): Promise<unknown> {
  return assertCredentialHostsAllowed(credentials).then(
    () => null,
    (err: unknown) => err,
  )
}

describe("hosts a person types into a credentials connection", () => {
  afterEach(() => _setEdition(null))

  it("refuses a link-local or metadata address on every edition, naming the field only", async () => {
    _setEdition("self_hosted")
    for (const host of ["169.254.169.254", "[fe80::1]", "0xa9fea9fe"]) {
      const err = await refusal({ imapHost: host, password: "pw" })
      expect(err).toMatchObject({ code: "host_not_allowed", field: "imapHost" })
      expect(String((err as Error).message)).not.toContain(host)
    }
  })

  it("refuses private and loopback addresses on the managed edition only", async () => {
    _setEdition("managed")
    for (const host of ["10.0.0.5", "127.0.0.1", "localhost", "192.168.1.10"]) {
      expect(await refusal({ smtpHost: host })).toMatchObject({ code: "host_not_allowed" })
    }
    _setEdition("self_hosted")
    expect(await refusal({ smtpHost: "192.168.1.10" })).toBeNull()
  })

  it("lets a public server through and ignores fields that name no host", async () => {
    _setEdition("managed")
    expect(await refusal({ imapHost: "8.8.8.8", password: "169.254.169.254" })).toBeNull()
  })
})
