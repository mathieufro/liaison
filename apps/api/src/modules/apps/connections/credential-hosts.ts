// SPDX-License-Identifier: FSL-1.1-ALv2
//
// THE SERVERS A PERSON TYPES INTO A CREDENTIALS CONNECTION.
//
// A credentials connection can name its own server (an IMAP mailbox's
// `imapHost` and `smtpHost`): the connection check connects to it before the
// account is kept, and every sync connects to it after. Typed by a person, on
// a card or in Settings, such a host must never point the server at itself or
// its network: a link-local or cloud metadata address is refused everywhere,
// and on the managed edition (one server, many organizations) any private,
// loopback or reserved address is refused too. A self-hosted server keeps its
// own LAN mail server reachable. The name is resolved, so a public name that
// points inside is refused like the address itself.
import { lookup } from "node:dns/promises"
import { isManagedEdition } from "~/lib/edition"
import { isAlwaysBlockedIp, isPrivateIp } from "~/lib/ip-classify"
import { CredentialRefusedError } from "~/modules/apps/connections/service"

/** A credential field that names a server to connect to. */
const HOST_FIELD = /host$/i

const LOOKUP_TIMEOUT_MS = 3_000

/** The addresses `host` resolves to; none when it does not resolve (the connection then fails by itself). */
async function addressesOf(host: string): Promise<string[]> {
  try {
    const found = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("lookup timed out")), LOOKUP_TIMEOUT_MS),
      ),
    ])
    return found.map((a) => a.address)
  } catch {
    return []
  }
}

function refused(address: string): boolean {
  return isAlwaysBlockedIp(address) || (isManagedEdition() && isPrivateIp(address))
}

/**
 * Refuses (422, {@link CredentialRefusedError} `host_not_allowed`) a host field
 * that is, or resolves to, an address this server must not connect to for a
 * person. The message names the field, never the value.
 */
export async function assertCredentialHostsAllowed(
  credentials: Record<string, string>,
): Promise<void> {
  for (const [field, raw] of Object.entries(credentials)) {
    if (!HOST_FIELD.test(field) || typeof raw !== "string") continue
    const host = raw.trim().replace(/^\[|\]$/g, "")
    if (!host) continue
    const addresses = [host, ...(await addressesOf(host))]
    if (addresses.some(refused)) {
      throw new CredentialRefusedError(
        "host_not_allowed",
        field,
        `The server in "${field}" is a private or reserved address this server does not connect to. Use the provider's public server name.`,
      )
    }
  }
}
