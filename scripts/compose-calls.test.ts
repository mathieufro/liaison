// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The calls media server in deploy/docker-compose.yml (docs/self-hosting/calls.md):
// an opt-in `livekit` service (profile `calls`, so a stack without calls is
// unchanged), pinned by digest, on the host network with limits and no
// capability, its config rendered from deploy/.env, never publishing its
// signalling port; and the app processes getting LIVEKIT_* and the
// `livekit-host` name of this host.
import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const ROOT = path.resolve(import.meta.dir, "..")
const text = readFileSync(path.join(ROOT, "deploy/docker-compose.yml"), "utf8")

interface Service {
  image?: string
  profiles?: string[]
  network_mode?: string
  ports?: unknown[]
  cap_drop?: string[]
  cap_add?: string[]
  read_only?: boolean
  user?: string
  mem_limit?: string
  cpus?: string | number
  pids_limit?: number
  security_opt?: string[]
  healthcheck?: { test?: string[] }
  environment?: Record<string, string>
  extra_hosts?: string[]
  depends_on?: Record<string, unknown>
}
const compose = Bun.YAML.parse(text) as { services: Record<string, Service> }
const lk = compose.services.livekit!

/** Compose's own `${NAME:-default}` interpolation, enough for this file. */
function interpolate(s: string, env: Record<string, string>): string {
  let out = s
  for (let i = 0; i < 5; i++) {
    out = out.replace(/\$\{([A-Z0-9_]+)(?::-([^${}]*))?\}/g, (_, n: string, d?: string) =>
      env[n] ? env[n]! : (d ?? ""),
    )
  }
  return out
}

describe("the livekit service", () => {
  it("is opt-in: profile calls, nothing depends on it", () => {
    expect(lk.profiles).toEqual(["calls"])
    for (const [name, svc] of Object.entries(compose.services)) {
      expect(Object.keys(svc.depends_on ?? {}), name).not.toContain("livekit")
    }
  })

  it("is pinned by version and digest", () => {
    expect(lk.image).toMatch(/^livekit\/livekit-server:v1\.\d+\.\d+@sha256:[0-9a-f]{64}$/)
  })

  it("runs on the host network and publishes nothing (7880 never public)", () => {
    expect(lk.network_mode).toBe("host")
    expect(lk.ports).toBeUndefined()
    expect(text).not.toMatch(/["']?[\d.]*:?7880:7880/)
  })

  it("is hardened and bounded", () => {
    expect(lk.cap_drop).toEqual(["ALL"])
    expect(lk.cap_add).toBeUndefined()
    expect(lk.read_only).toBe(true)
    expect(lk.user).toBe("65534:65534")
    expect(lk.security_opt).toContain("no-new-privileges:true")
    expect(lk.mem_limit).toBe(`\${LIVEKIT_MEM_LIMIT:-1g}`)
    expect(lk.cpus).toBe(`\${LIVEKIT_CPUS:-2.0}`)
    expect(lk.pids_limit).toBeGreaterThan(0)
    expect(lk.healthcheck?.test?.join(" ")).toContain("http://127.0.0.1:7880/")
  })

  it("renders its config from deploy/.env: ports, node_ip, no auto-created rooms, TURN, keys, webhook", () => {
    const body = interpolate(lk.environment!.LIVEKIT_CONFIG!, {
      LIVEKIT_NODE_IP: "203.0.113.10",
      LIVEKIT_TURN_DOMAIN: "turn.example.com",
      LIVEKIT_API_KEY: "APIk",
      LIVEKIT_API_SECRET: "s3cret",
    })
    const cfg = Bun.YAML.parse(body) as Record<string, Record<string, unknown>>
    expect(cfg.port).toBe(7880 as never)
    expect(cfg.rtc).toEqual({
      port_range_start: 50000,
      port_range_end: 60000,
      tcp_port: 7881,
      use_external_ip: false,
      node_ip: "203.0.113.10",
    })
    expect(cfg.room).toEqual({ auto_create: false })
    expect(cfg.turn).toEqual({
      enabled: true,
      udp_port: 3478,
      tls_port: 5349,
      external_tls: true,
      domain: "turn.example.com",
    })
    expect(cfg.keys).toEqual({ APIk: "s3cret" })
    expect(cfg.webhook).toEqual({
      api_key: "APIk",
      urls: ["http://127.0.0.1:3000/webhooks/livekit"],
    })
    // No Redis: a single node.
    expect(cfg.redis).toBeUndefined()
    // The webhook follows APP_PORT, or an explicit URL.
    const other = Bun.YAML.parse(
      interpolate(lk.environment!.LIVEKIT_CONFIG!, { APP_PORT: "3900" }),
    ) as { webhook: { urls: string[] } }
    expect(other.webhook.urls).toEqual(["http://127.0.0.1:3900/webhooks/livekit"])
  })
})

describe("the app processes and the media server", () => {
  it("app, api and worker get the four LIVEKIT_* values, empty by default", () => {
    for (const name of ["app", "api", "worker"]) {
      const env = compose.services[name]!.environment!
      for (const key of [
        "LIVEKIT_URL",
        "LIVEKIT_PUBLIC_URL",
        "LIVEKIT_API_KEY",
        "LIVEKIT_API_SECRET",
      ]) {
        expect(env[key], `${name} ${key}`).toBe(`\${${key}:-}`)
      }
    }
  })

  it("reach this host as livekit-host on its IPv4, never host-gateway", () => {
    for (const name of ["app", "api", "worker"]) {
      expect(compose.services[name]!.extra_hosts).toEqual([
        `livekit-host:\${LIVEKIT_HOST_IP:-127.0.0.1}`,
      ])
    }
    expect(text).not.toContain('host-gateway"')
  })

  it("the server reads an empty LIVEKIT_* as unset (compose passes unset ones as empty)", () => {
    const env = readFileSync(path.join(ROOT, "apps/api/src/lib/env.ts"), "utf8")
    for (const key of [
      "LIVEKIT_URL",
      "LIVEKIT_PUBLIC_URL",
      "LIVEKIT_API_KEY",
      "LIVEKIT_API_SECRET",
    ]) {
      expect(env).toMatch(new RegExp(`${key}: z\\.preprocess\\(unsetIfEmpty,`))
    }
  })
})
