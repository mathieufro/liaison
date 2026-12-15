// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The backend registry: the app resolves every carrier backend through here. Today Boxtal is
// the only one; which backends run for an org is decided by their own readiness (the Boxtal
// connection), with no other read, so a run makes no bridge call it did not make before.
// The list is built on demand (never a module-level array of backend objects) so that no
// import order can reach a backend before its module has initialised.

import { boxtalBackend } from "./boxtal/index"
import { backendIdOfOffer, backendIdOfRow } from "./rows"
import type { BackendId, CarrierBackend, CarrierCtx, Result } from "./types"

export interface RegistryError {
  code: string
  message: string
}

let testBackends: CarrierBackend[] | null = null

function registered(): CarrierBackend[] {
  return testBackends ?? [boxtalBackend]
}

/** Tests only: replace the registered backends (`resetBackendsForTest` restores them). */
export function setBackendsForTest(list: CarrierBackend[]): void {
  testBackends = list
}

export function resetBackendsForTest(): void {
  testBackends = null
}

/**
 * The backends that can run for this org, in registry order. When none can, the error is the
 * Boxtal backend's own (today's "connect Boxtal" envelope), else the first backend's.
 */
export async function backendsFor(
  ctx: CarrierCtx,
): Promise<Result<CarrierBackend[], RegistryError>> {
  const ready: CarrierBackend[] = []
  let boxtalError: RegistryError | null = null
  let firstError: RegistryError | null = null
  for (const backend of registered()) {
    const r = await backend.ready(ctx)
    if (r.ok) {
      ready.push(backend)
      continue
    }
    firstError ??= r.error
    if (backend.id === "boxtal") boxtalError = r.error
  }
  if (ready.length > 0) return { ok: true, value: ready }
  const error = boxtalError ??
    firstError ?? { code: "backend_unavailable", message: "No shipping backend is available." }
  return { ok: false, error }
}

function lookup(id: string): Result<CarrierBackend, RegistryError> {
  const backend = registered().find((b) => b.id === id)
  if (backend) return { ok: true, value: backend }
  return {
    ok: false,
    error: {
      code: "backend_unavailable",
      message: `The shipping backend "${id}" is not available.`,
    },
  }
}

/** A registered backend by id; throws when it is not registered (a programming error). */
export function backendById(id: BackendId): CarrierBackend {
  const r = lookup(id)
  if (!r.ok) throw new Error(r.error.message)
  return r.value
}

/** The backend a stored shipment row belongs to (absent = boxtal). */
export function backendOf(row: {
  carrier_backend?: unknown
}): Result<CarrierBackend, RegistryError> {
  return lookup(backendIdOfRow(row))
}

/** The backend that priced an offer (absent = boxtal). */
export function backendOfOffer(offer: {
  offer_code: string
  backend?: unknown
}): Result<CarrierBackend, RegistryError> {
  return lookup(backendIdOfOffer(offer))
}

/**
 * Whether a stored row's label arrives after the create (and is polled, alerted on when missing,
 * and read for a tracking number). An unknown backend reads as asynchronous: the path every row
 * took before the seam.
 */
export function labelArrivesLater(row: { carrier_backend?: unknown }): boolean {
  const backend = backendOf(row)
  return !backend.ok || backend.value.capabilities.asyncLabel
}
