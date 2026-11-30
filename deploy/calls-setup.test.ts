// SPDX-License-Identifier: FSL-1.1-ALv2
//
// deploy/calls-setup.sh: the key pair it writes to deploy/.env (once, never
// printed), the other LIVEKIT_* values, the `calls` profile, and the DNS,
// firewall and Caddy instructions it prints. Runs on a copy of an env file.
import { afterEach, describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SCRIPT = join(import.meta.dir, "calls-setup.sh")
const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function sandbox(envText = "BASE_URL=https://liaison.example.com\nAPP_PORT=3000\n") {
  const root = mkdtempSync(join(tmpdir(), "calls-setup-"))
  dirs.push(root)
  const envFile = join(root, ".env")
  writeFileSync(envFile, envText)
  const run = (args: string[]) => {
    const proc = Bun.spawnSync(["bash", SCRIPT, "--env-file", envFile, ...args], {
      env: { PATH: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin", HOME: root },
      stdout: "pipe",
      stderr: "pipe",
    })
    return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() }
  }
  const env = () => {
    const out: Record<string, string> = {}
    for (const line of readFileSync(envFile, "utf8").split("\n")) {
      const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line)
      if (m) out[m[1]!] = m[2]!
    }
    return out
  }
  return { run, env, envFile }
}

const IPS = ["--public-ip", "203.0.113.10", "--host-ip", "10.0.0.5"]

describe("calls-setup.sh", () => {
  it("writes the key pair and the LIVEKIT_* values, and never prints the secret", () => {
    const s = sandbox()
    const r = s.run(["--domain", "example.com", ...IPS])
    expect(r.err).toBe("")
    expect(r.code).toBe(0)
    const e = s.env()
    expect(e.LIVEKIT_API_KEY).toMatch(/^API[0-9a-f]{16}$/)
    expect(e.LIVEKIT_API_SECRET).toMatch(/^[0-9a-f]{64}$/)
    expect(e.LIVEKIT_URL).toBe("http://livekit-host:7880")
    expect(e.LIVEKIT_PUBLIC_URL).toBe("wss://rtc.example.com")
    expect(e.LIVEKIT_NODE_IP).toBe("203.0.113.10")
    expect(e.LIVEKIT_HOST_IP).toBe("10.0.0.5")
    expect(e.LIVEKIT_TURN_DOMAIN).toBe("turn.example.com")
    expect(e.LIVEKIT_WEBHOOK_URL).toBe("http://127.0.0.1:3000/webhooks/livekit")
    expect(e.COMPOSE_PROFILES).toBe("calls")
    expect(e.BASE_URL).toBe("https://liaison.example.com")
    expect(r.out).not.toContain(e.LIVEKIT_API_SECRET!)
    expect(r.out).not.toContain(e.LIVEKIT_API_KEY!)
    // The file holds secrets: owner only.
    expect(statSync(s.envFile).mode & 0o077).toBe(0)
  })

  it("prints the DNS records, the firewall rules and the Caddy sites", () => {
    const s = sandbox()
    const { out } = s.run(["--domain", "example.com", ...IPS])
    expect(out).toContain("rtc.example.com   A   203.0.113.10")
    expect(out).toContain("turn.example.com  A   203.0.113.10")
    expect(out).toContain("DNS only, never proxied")
    expect(out).toContain("UDP 50000-60000")
    expect(out).toContain("TCP 7881")
    expect(out).toContain("UDP 3478")
    expect(out).toContain("sudo ufw allow 50000:60000/udp")
    expect(out).toContain("Never open 7880 or 5349")
    // No rule ever opens the signalling port or the plain TURN/TLS listener.
    expect(out).not.toMatch(/ufw allow (7880|5349)/)
    expect(out).toContain("rtc.example.com {\n\treverse_proxy 127.0.0.1:7880 {")
    expect(out).toContain("@turn tls sni turn.example.com")
    expect(out).toContain("proxy 127.0.0.1:5349")
    expect(out).toContain("Without the layer4 module")
    expect(out).toContain("docker compose -f deploy/docker-compose.yml up -d")
  })

  it("keeps the key pair on a rerun, makes a new one with --rotate-keys", () => {
    const s = sandbox()
    s.run(["--domain", "example.com", ...IPS])
    const first = s.env()
    const again = s.run(["--domain", "example.com", ...IPS])
    expect(again.out).toContain("kept the existing key pair")
    expect(s.env().LIVEKIT_API_SECRET).toBe(first.LIVEKIT_API_SECRET!)
    expect(s.env().COMPOSE_PROFILES).toBe("calls")
    s.run(["--domain", "example.com", ...IPS, "--rotate-keys"])
    expect(s.env().LIVEKIT_API_SECRET).not.toBe(first.LIVEKIT_API_SECRET!)
    // One line per key, never appended twice.
    const text = readFileSync(s.envFile, "utf8")
    expect(text.match(/^LIVEKIT_API_SECRET=/gm)?.length).toBe(1)
  })

  it("reads quoted values in the env file", () => {
    const s = sandbox("BASE_URL='https://liaison.example.com'\nAPP_PORT='3900'\nCOMPOSE_PROFILES=\"meaning\"\n")
    const r = s.run(["--domain", "example.com", ...IPS])
    expect(r.code).toBe(0)
    expect(r.out).not.toContain("BASE_URL is not an https address")
    expect(s.env().LIVEKIT_WEBHOOK_URL).toBe("http://127.0.0.1:3900/webhooks/livekit")
    expect(s.env().COMPOSE_PROFILES).toBe("meaning,calls")
  })

  it("adds calls to the profiles already set", () => {
    const s = sandbox("BASE_URL=https://l.example.com\nCOMPOSE_PROFILES=meaning\n")
    s.run(["--domain", "example.com", ...IPS])
    expect(s.env().COMPOSE_PROFILES).toBe("meaning,calls")
  })

  it("takes other names, and a webhook URL for a rolling deploy", () => {
    const s = sandbox()
    const r = s.run([
      "--rtc-host",
      "media.example.org",
      "--turn-host",
      "relay.example.org",
      "--webhook-url",
      "https://liaison.example.org/webhooks/livekit",
      ...IPS,
    ])
    expect(r.code).toBe(0)
    expect(s.env().LIVEKIT_PUBLIC_URL).toBe("wss://media.example.org")
    expect(s.env().LIVEKIT_TURN_DOMAIN).toBe("relay.example.org")
    expect(s.env().LIVEKIT_WEBHOOK_URL).toBe("https://liaison.example.org/webhooks/livekit")
  })

  it("says so when the public address is private or Liaison is not on https", () => {
    const s = sandbox("BASE_URL=http://127.0.0.1:3000\n")
    const r = s.run(["--domain", "example.com", "--host-ip", "10.0.0.5"])
    expect(r.code).toBe(0)
    expect(r.out).toContain("10.0.0.5 is a private address")
    expect(r.out).toContain("Calls need Liaison on a domain with https")
  })

  it("refuses bad input without touching the env file", () => {
    for (const args of [
      [...IPS],
      ["--domain", "not a domain", ...IPS],
      ["--domain", "example.com", "--public-ip", "300.1.1.1", "--host-ip", "10.0.0.5"],
      ["--domain", "example.com", "--rtc-host", "x.example.com", "--turn-host", "x.example.com", ...IPS],
      ["--domain", "example.com", ...IPS, "--webhook-url", "http://x/other"],
      ["--bogus"],
    ]) {
      const s = sandbox()
      const before = readFileSync(s.envFile, "utf8")
      const r = s.run(args)
      expect(r.code).not.toBe(0)
      expect(r.err).toContain("error:")
      expect(readFileSync(s.envFile, "utf8")).toBe(before)
    }
  })
})
