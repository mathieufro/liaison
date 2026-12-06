// SPDX-License-Identifier: FSL-1.1-ALv2
// The one READY decision for every *.realquery.test.ts (real-model desktop
// tests). `LIAISON_REALQUERY=off` forces a skip, so a scheduled run and an
// on-demand run from a signed-in shell test the same thing. Otherwise: macOS
// with the Claude Code CLI on PATH, signed in.

export function realQueryOff(env: Record<string, string | undefined> = process.env): boolean {
  return env.LIAISON_REALQUERY === "off"
}

export function signedIn(
  opts: {
    env?: Record<string, string | undefined>
    platform?: string
    authStatus?: () => string
  } = {},
): boolean {
  if (realQueryOff(opts.env)) return false
  if ((opts.platform ?? process.platform) !== "darwin") return false
  try {
    // No claude on PATH throws here: skipped, never failed.
    const out =
      opts.authStatus?.() ??
      Bun.spawnSync(["claude", "auth", "status"], {
        stdout: "pipe",
        stderr: "pipe",
      }).stdout.toString()
    return (JSON.parse(out) as { loggedIn?: boolean }).loggedIn === true
  } catch {
    return false
  }
}
