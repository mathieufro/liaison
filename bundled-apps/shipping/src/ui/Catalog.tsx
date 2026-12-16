// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Catalog surface — shipping profiles, packs (compound, with a stale-ref guard),
// and local products. Thin presentation glue over the `packages_list` catalog
// tool, composed entirely from the shared Boxtal UI kit so it stays visually
// identical to the invoicing app.

import { CardTable, type CardTableColumn } from "@liaison/app-ui/card-table"
import { app } from "@liaison/host"
import { type Component, createSignal, For, Show } from "solid-js"
import { tr } from "./i18n"
import {
  Badge,
  Button,
  Card,
  EmptyState,
  formatWeight,
  inputClass,
  PageHeader,
  SectionLabel,
} from "./kit"

interface VariantRef {
  product_source: string
  product_id: string
  /** Its SKU when the app knows it: what the catalog names it by. */
  sku?: string | null
}
/** One shared shipping profile with the variants that use it. */
interface ProfileRow {
  id: string
  label?: string | null
  short_code?: string | null
  unit_weight: number
  variants: VariantRef[]
  /** Its short codes' sync onto the products: null when in sync. */
  short_code_sync?: { state: "pending" | "conflict"; skus: string[]; detail: string | null } | null
}
/** A variant a resolved row found with no profile. */
interface UnprofiledRow extends VariantRef {
  description: string | null
  rows: number
}
interface PackRow {
  id: string
  name: string
  gross_weight: number
  stale: boolean
  components: Array<{
    product_source: string
    product_id: string
    quantity: number
    label: string | null
  }>
}
interface LocalRow {
  id: string
  sku: string
  label: string
}
interface CatalogData {
  shared_profiles: ProfileRow[]
  unprofiled_variants: UnprofiledRow[]
  packs: PackRow[]
  local_products: LocalRow[]
}

/** A pack/profile validation flag the resolver depends on. */
export function profileHasWeight(p: { unit_weight: number | null | undefined }): boolean {
  return typeof p.unit_weight === "number" && p.unit_weight > 0
}

async function fetchCatalog(): Promise<CatalogData> {
  try {
    const res = await app.invokeTool<CatalogData>("packages_list", {})
    return {
      shared_profiles: res.shared_profiles ?? [],
      unprofiled_variants: res.unprofiled_variants ?? [],
      packs: res.packs ?? [],
      local_products: res.local_products ?? [],
    }
  } catch {
    return { shared_profiles: [], unprofiled_variants: [], packs: [], local_products: [] }
  }
}

/** A variant's id as a person reads it: a Shopify gid ("gid://shopify/ProductVariant/42") is
 *  its number ("42"); any other id stays as it is. */
export function variantIdLabel(productId: string): string {
  const gid = /^gid:\/\/[^/]+\/[^/]+\/(.+)$/.exec(productId)
  return gid ? gid[1]! : productId
}

/** Where a variant comes from, as a name ("Shopify"), never the stored key ("shopify"). */
export function productSourceLabel(source: string): string {
  if (source === "shopify") return "Shopify"
  if (source === "woocommerce") return "WooCommerce"
  if (source === "local") return tr("Local")
  return source.charAt(0).toUpperCase() + source.slice(1).replace(/_/g, " ")
}

/** A pack component's name: its own label unless that is only an id, else the name of the
 *  shipping profile its variant uses, else the variant's number. Never a raw gid. */
export function componentLabel(
  c: { product_id: string; label: string | null },
  profiles: ProfileRow[],
): string {
  const own = c.label?.trim()
  if (own && own !== c.product_id && !own.startsWith("gid://")) return own
  const profile = profiles.find((p) => p.variants.some((v) => v.product_id === c.product_id))
  if (profile?.label) return profile.label
  return variantIdLabel(c.product_id)
}

/** What a profile is called in the catalog: its label, else its short code, else its first variant. */
export function profileName(p: ProfileRow): string {
  const first = p.variants[0]
  return p.label || p.short_code || (first ? first.sku || variantIdLabel(first.product_id) : p.id)
}

/** "Link to existing profile" on one unprofiled variant: inline, a profile picker and a Link button. */
const LinkVariant: Component<{
  variant: UnprofiledRow
  profiles: ProfileRow[]
  onLinked: () => void
}> = (props) => {
  const [open, setOpen] = createSignal(false)
  const [choice, setChoice] = createSignal("")
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  // Set when the variant turned out to use another profile already: the tool previewed the move.
  const [movePreview, setMovePreview] = createSignal<string[] | null>(null)
  const key = () => `${props.variant.product_source}-${props.variant.product_id}`
  const link = async (confirm = false) => {
    if (!choice()) return
    setBusy(true)
    setError(null)
    try {
      const res = await app.invokeTool<{
        preview?: boolean
        differences?: Array<{ field: string }>
      }>("product_profile_link", {
        product_source: props.variant.product_source,
        product_id: props.variant.product_id,
        profile_id: choice(),
        ...(confirm ? { confirm: true } : {}),
      })
      if (res.preview) {
        setMovePreview((res.differences ?? []).map((d) => d.field))
        return
      }
      setMovePreview(null)
      setOpen(false)
      props.onLinked()
    } catch (e) {
      setError(
        tr("Could not save: {{message}}", { message: e instanceof Error ? e.message : String(e) }),
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <Show
      when={open()}
      fallback={
        <Button
          variant="ghost"
          testid={`boxtal-unprofiled-link-${key()}`}
          onClick={() => setOpen(true)}
        >
          {tr("Link to existing profile")}
        </Button>
      }
    >
      <span class="flex flex-wrap items-center gap-2">
        <select
          class={inputClass}
          data-testid={`boxtal-unprofiled-select-${key()}`}
          aria-label={tr("Choose a profile")}
          value={choice()}
          onChange={(e) => setChoice(e.currentTarget.value)}
        >
          <option value="">{tr("Choose a profile")}</option>
          <For each={props.profiles}>
            {(p) => (
              <option value={p.id}>
                {profileName(p)} · {formatWeight(p.unit_weight)}
              </option>
            )}
          </For>
        </select>
        <Button
          variant="primary"
          testid={`boxtal-unprofiled-confirm-${key()}`}
          disabled={!choice() || busy()}
          onClick={() => void link()}
        >
          {tr("Link")}
        </Button>
        <Show when={movePreview()}>
          {(fields) => (
            <span
              class="flex flex-wrap items-center gap-2"
              data-testid={`boxtal-unprofiled-move-${key()}`}
            >
              <span class="text-[11.5px] text-text-secondary">
                {fields().length > 0
                  ? tr(
                      "This variant already uses another profile. Moving it changes {{fields}} and puts it in the chosen profile's packs.",
                      { fields: fields().join(", ") },
                    )
                  : tr(
                      "This variant already uses another profile. Moving it puts it in the chosen profile's packs.",
                    )}
              </span>
              <Button
                variant="primary"
                testid={`boxtal-unprofiled-move-confirm-${key()}`}
                disabled={busy()}
                onClick={() => void link(true)}
              >
                {tr("Move it")}
              </Button>
            </span>
          )}
        </Show>
        <Button
          variant="ghost"
          testid={`boxtal-unprofiled-cancel-${key()}`}
          onClick={() => setOpen(false)}
        >
          {tr("Cancel")}
        </Button>
        <Show when={error()}>
          <span class="text-[11.5px] text-error" data-testid={`boxtal-unprofiled-error-${key()}`}>
            {error()}
          </span>
        </Show>
      </span>
    </Show>
  )
}

/** Delete an unused profile, confirmed inline. */
const DeleteProfile: Component<{ profile: ProfileRow; onDeleted: () => void }> = (props) => {
  const [confirming, setConfirming] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const remove = async () => {
    setError(null)
    try {
      await app.invokeTool("product_profile_delete", { profile_id: props.profile.id })
      props.onDeleted()
    } catch (e) {
      setError(
        tr("Could not save: {{message}}", { message: e instanceof Error ? e.message : String(e) }),
      )
    }
  }
  return (
    <Show
      when={confirming()}
      fallback={
        <Button
          variant="ghost"
          testid={`boxtal-profile-delete-${props.profile.id}`}
          onClick={() => setConfirming(true)}
        >
          {tr("Delete")}
        </Button>
      }
    >
      <span class="flex items-center gap-2">
        <span class="text-[11.5px] text-text-secondary">{tr("Delete this profile?")}</span>
        <Button
          variant="primary"
          testid={`boxtal-profile-delete-confirm-${props.profile.id}`}
          onClick={() => void remove()}
        >
          {tr("Delete")}
        </Button>
        <Button
          variant="ghost"
          testid={`boxtal-profile-delete-cancel-${props.profile.id}`}
          onClick={() => setConfirming(false)}
        >
          {tr("Cancel")}
        </Button>
        <Show when={error()}>
          <span class="text-[11.5px] text-error">{error()}</span>
        </Show>
      </span>
    </Show>
  )
}

/** One component line of a new pack: which product, how many. */
interface ComponentDraft {
  ref: string
  quantity: number
}

/** A product a pack can hold: a local SKU or a profiled store variant, as `<source>:<id>`. */
export function packChoices(
  locals: LocalRow[],
  profiles: ProfileRow[],
): Array<{ ref: string; label: string }> {
  const out = locals.map((l) => ({ ref: `local:${l.sku}`, label: `${l.label} (${l.sku})` }))
  for (const p of profiles)
    for (const v of p.variants)
      out.push({ ref: `${v.product_source}:${v.product_id}`, label: profileName(p) })
  return out
}

/** The `pack_upsert` call of the form, or the reason it cannot be sent yet. */
export function packUpsertParams(f: {
  name: string
  weight: string
  length: string
  width: string
  height: string
  components: ComponentDraft[]
}): { ok: true; params: Record<string, unknown> } | { ok: false; reason: string } {
  const name = f.name.trim()
  const num = (v: string) => Number(v.replace(",", "."))
  const [w, l, wd, h] = [num(f.weight), num(f.length), num(f.width), num(f.height)]
  if (!name) return { ok: false, reason: "Give the pack a name." }
  if (![w, l, wd, h].every((n) => Number.isFinite(n) && n > 0))
    return { ok: false, reason: "Weight and the three sizes are numbers above zero." }
  const components = f.components
    .filter((c) => c.ref && c.quantity > 0)
    .map((c) => {
      const at = c.ref.indexOf(":")
      return {
        product_source: c.ref.slice(0, at),
        product_id: c.ref.slice(at + 1),
        quantity: c.quantity,
      }
    })
  if (components.length === 0) return { ok: false, reason: "Add at least one product to the pack." }
  return {
    ok: true,
    params: { name, gross_weight: w, length: l, width: wd, height: h, components },
  }
}

/** "+ New pack": a pack's name, gross weight, carton size and products, saved by `pack_upsert`. */
const NewPack: Component<{
  locals: LocalRow[]
  profiles: ProfileRow[]
  onClose: () => void
  onSaved: () => void
}> = (props) => {
  const [name, setName] = createSignal("")
  const [weight, setWeight] = createSignal("")
  const [length, setLength] = createSignal("")
  const [width, setWidth] = createSignal("")
  const [height, setHeight] = createSignal("")
  const [components, setComponents] = createSignal<ComponentDraft[]>([{ ref: "", quantity: 1 }])
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const choices = () => packChoices(props.locals, props.profiles)
  const setLine = (i: number, patch: Partial<ComponentDraft>) =>
    setComponents((all) => all.map((c, j) => (j === i ? { ...c, ...patch } : c)))
  const save = async () => {
    const built = packUpsertParams({
      name: name(),
      weight: weight(),
      length: length(),
      width: width(),
      height: height(),
      components: components(),
    })
    if (!built.ok) {
      setError(tr(built.reason))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await app.invokeTool("pack_upsert", built.params)
      props.onSaved()
    } catch (e) {
      setError(
        tr("Could not save: {{message}}", { message: e instanceof Error ? e.message : String(e) }),
      )
    } finally {
      setBusy(false)
    }
  }
  const field = (
    label: string,
    value: () => string,
    set: (v: string) => void,
    testid: string,
    mode?: "decimal",
  ) => (
    <label class="flex min-w-0 flex-col gap-1 text-[11.5px] text-text-secondary">
      {label}
      <input
        class={inputClass}
        data-testid={testid}
        inputmode={mode}
        value={value()}
        onInput={(e) => set(e.currentTarget.value)}
      />
    </label>
  )
  return (
    <Card>
      <div class="space-y-3 p-4" data-testid="boxtal-new-pack-form">
        <SectionLabel>{tr("New pack")}</SectionLabel>
        {field(tr("Name"), name, setName, "boxtal-new-pack-name")}
        <div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {field(tr("Gross weight (kg)"), weight, setWeight, "boxtal-new-pack-weight", "decimal")}
          {field(tr("Length (cm)"), length, setLength, "boxtal-new-pack-length", "decimal")}
          {field(tr("Width (cm)"), width, setWidth, "boxtal-new-pack-width", "decimal")}
          {field(tr("Height (cm)"), height, setHeight, "boxtal-new-pack-height", "decimal")}
        </div>
        <div class="space-y-2">
          <span class="text-[11.5px] text-text-secondary">{tr("Products in the pack")}</span>
          <For each={components()}>
            {(c, i) => (
              <div class="flex flex-wrap items-center gap-2">
                <select
                  class={inputClass}
                  data-testid={`boxtal-new-pack-product-${i()}`}
                  aria-label={tr("Product")}
                  value={c.ref}
                  onChange={(e) => setLine(i(), { ref: e.currentTarget.value })}
                >
                  <option value="">{tr("Choose a product")}</option>
                  <For each={choices()}>{(o) => <option value={o.ref}>{o.label}</option>}</For>
                </select>
                <input
                  class={`${inputClass} w-16`}
                  data-testid={`boxtal-new-pack-quantity-${i()}`}
                  aria-label={tr("Quantity")}
                  inputmode="numeric"
                  value={String(c.quantity)}
                  onInput={(e) =>
                    setLine(i(), {
                      quantity: Math.max(0, Math.trunc(Number(e.currentTarget.value) || 0)),
                    })
                  }
                />
              </div>
            )}
          </For>
          <Button
            variant="ghost"
            testid="boxtal-new-pack-add-product"
            onClick={() => setComponents((all) => [...all, { ref: "", quantity: 1 }])}
          >
            {tr("+ Add a product")}
          </Button>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            testid="boxtal-new-pack-save"
            disabled={busy()}
            onClick={() => void save()}
          >
            {tr("Create the pack")}
          </Button>
          <Button variant="ghost" testid="boxtal-new-pack-cancel" onClick={props.onClose}>
            {tr("Cancel")}
          </Button>
          <Show when={error()}>
            <span class="text-[11.5px] text-error" data-testid="boxtal-new-pack-error">
              {error()}
            </span>
          </Show>
        </div>
      </div>
    </Card>
  )
}

export const Catalog: Component = () => {
  const [data, { refetch }] = app.createResource(fetchCatalog)
  const profiles = () => data()?.shared_profiles ?? []
  const unprofiled = () => data()?.unprofiled_variants ?? []
  const reload = () => void refetch()
  const packs = () => data()?.packs ?? []
  const locals = () => data()?.local_products ?? []
  const [newPack, setNewPack] = createSignal(false)

  return (
    <div class="flex h-full min-h-0 flex-col" data-testid="boxtal-catalog">
      <PageHeader
        title="Catalog"
        subtitle="Shipping profiles, packs & local products"
        testid="boxtal-catalog-header"
        actions={
          <Button variant="primary" testid="boxtal-new-pack" onClick={() => setNewPack(true)}>
            {tr("+ New pack")}
          </Button>
        }
      />

      <div class="flex-1 space-y-4 overflow-auto p-5" data-testid="boxtal-catalog-body">
        <Show when={newPack()}>
          <NewPack
            locals={locals()}
            profiles={profiles()}
            onClose={() => setNewPack(false)}
            onSaved={() => {
              setNewPack(false)
              reload()
            }}
          />
        </Show>
        {/* ── 1) Product shipping profiles ───────────────────────────────── */}
        <Card>
          <div class="border-b border-border-subtle px-4 py-2.5">
            <SectionLabel>{tr("Product shipping profiles")}</SectionLabel>
          </div>
          <Show
            when={profiles().length > 0}
            fallback={
              <EmptyState testid="boxtal-catalog-profiles-empty" title={tr("No shipping profiles")}>
                {tr("Profiles carry a product's unit weight so packs and quotes can be priced.")}
              </EmptyState>
            }
          >
            <div data-testid="boxtal-catalog-profiles-table">
              <CardTable
                rows={profiles()}
                rowKey={(p) => p.id}
                // A profile with no unit weight cannot price a quote. The marker
                // rides the row itself, so the row is identifiable as broken
                // without reading the badge text.
                rowAttrs={(p) => ({ "data-invalid": String(!profileHasWeight(p)) })}
                columns={[
                  {
                    key: "product",
                    header: tr("Profile"),
                    role: "anchor",
                    cell: (p) => (
                      <span class="flex items-center gap-2">
                        <span class="text-text">{profileName(p)}</span>
                        <Show when={p.short_code && p.short_code !== profileName(p)}>
                          <span class="font-mono text-text-tertiary">{p.short_code}</span>
                        </Show>
                      </span>
                    ),
                  },
                  {
                    key: "variants",
                    header: tr("Variants"),
                    role: "secondary",
                    cell: (p) => (
                      <span
                        class="flex flex-wrap gap-1.5"
                        data-testid={`boxtal-profile-variants-${p.id}`}
                      >
                        <For each={p.variants}>
                          {(v) => (
                            <span class="inline-flex items-center gap-1.5">
                              <span class="font-mono" title={variantIdLabel(v.product_id)}>
                                {v.sku || variantIdLabel(v.product_id)}
                              </span>
                              <Badge tone="accent">{productSourceLabel(v.product_source)}</Badge>
                            </span>
                          )}
                        </For>
                      </span>
                    ),
                  },
                  {
                    key: "weight",
                    header: tr("Unit weight"),
                    role: "meta",
                    numeric: true,
                    align: "right",
                    cell: (p) => formatWeight(p.unit_weight),
                  },
                  {
                    key: "missing-weight",
                    header: tr("Status"),
                    role: "meta",
                    cell: (p) => (
                      <span class="flex items-center gap-2">
                        <Show when={!profileHasWeight(p)}>
                          <Badge tone="warning" dot>
                            {tr("Missing weight")}
                          </Badge>
                          <Button variant="ghost" testid={`boxtal-profile-fix-${p.id}`}>
                            {tr("Fix")}
                          </Button>
                        </Show>
                        <Show when={p.short_code_sync}>
                          {(sync) => (
                            <span
                              data-testid={`boxtal-profile-code-sync-${p.id}`}
                              data-state={sync().state}
                              title={[sync().skus.join(", "), sync().detail]
                                .filter(Boolean)
                                .join(": ")}
                            >
                              <Badge tone="neutral">
                                {sync().state === "conflict"
                                  ? tr("Short code conflicts with another profile")
                                  : tr("Short code not synced yet")}
                              </Badge>
                            </span>
                          )}
                        </Show>
                        <Show when={p.variants.length === 0}>
                          <Badge tone="neutral">{tr("Unused")}</Badge>
                          <DeleteProfile profile={p} onDeleted={reload} />
                        </Show>
                      </span>
                    ),
                  },
                ]}
              />
            </div>
          </Show>
        </Card>

        {/* ── 1b) Variants a resolved row found with no profile ──────────── */}
        <Show when={unprofiled().length > 0}>
          <Card>
            <div class="border-b border-border-subtle px-4 py-2.5">
              <SectionLabel>{tr("Variants without a shipping profile")}</SectionLabel>
            </div>
            <div class="space-y-2 p-4" data-testid="boxtal-catalog-unprofiled">
              <For each={unprofiled()}>
                {(v) => (
                  <div
                    class="flex flex-wrap items-center justify-between gap-3"
                    data-testid={`boxtal-unprofiled-${v.product_source}-${v.product_id}`}
                  >
                    <span class="flex flex-col">
                      <span class="text-[13px] text-text">
                        {v.description ?? variantIdLabel(v.product_id)}
                      </span>
                      <span class="font-mono text-[11.5px] text-text-tertiary">
                        {productSourceLabel(v.product_source)} {variantIdLabel(v.product_id)} ·{" "}
                        {tr("Seen on {{count}} row(s)", { count: v.rows })}
                      </span>
                    </span>
                    <LinkVariant variant={v} profiles={profiles()} onLinked={reload} />
                  </div>
                )}
              </For>
              <p class="text-[11.5px] text-text-tertiary">
                {tr("Rows already resolved keep their parcels until the next sync.")}
              </p>
            </div>
          </Card>
        </Show>

        {/* ── 2) Packs (compound) ─────────────────────────────────────────── */}
        <Card>
          <div class="border-b border-border-subtle px-4 py-2.5">
            <SectionLabel>Packs (compound)</SectionLabel>
          </div>
          <Show
            when={packs().length > 0}
            fallback={
              <EmptyState testid="boxtal-catalog-packs-empty" title="No packs">
                Packs bundle several products into one shippable parcel with a combined gross
                weight.
              </EmptyState>
            }
          >
            <div class="space-y-3 p-4" data-testid="boxtal-catalog-packs-list">
              <For each={packs()}>
                {(pk) => (
                  <Card class="bg-elevated">
                    <div data-stale={pk.stale}>
                      <div class="flex items-center justify-between gap-3 border-b border-border-subtle px-3 py-2">
                        <div class="flex items-center gap-2">
                          <span class="text-[13px] font-medium text-text">{pk.name}</span>
                          <Show when={pk.stale}>
                            <Badge tone="error" dot>
                              Stale ref
                            </Badge>
                          </Show>
                        </div>
                        <span class="font-mono tabular-nums text-[12.5px] text-text-secondary">
                          {formatWeight(pk.gross_weight)}
                        </span>
                      </div>
                      <div class="flex flex-wrap gap-1.5 px-3 py-2.5">
                        <Show
                          when={pk.components.length > 0}
                          fallback={
                            <span class="text-[11.5px] text-text-tertiary">No components</span>
                          }
                        >
                          <For each={pk.components}>
                            {(c) => (
                              <span class="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-surface px-2 py-0.5 text-[11.5px] text-text-secondary">
                                <span class="font-mono tabular-nums text-text-tertiary">
                                  {c.quantity}×
                                </span>
                                <span class="text-text">{componentLabel(c, profiles())}</span>
                              </span>
                            )}
                          </For>
                        </Show>
                      </div>
                    </div>
                  </Card>
                )}
              </For>
            </div>
          </Show>
        </Card>

        {/* ── 3) Local products ───────────────────────────────────────────── */}
        <Card>
          <div class="border-b border-border-subtle px-4 py-2.5">
            <SectionLabel>Local products</SectionLabel>
          </div>
          <Show
            when={locals().length > 0}
            fallback={
              <EmptyState testid="boxtal-catalog-locals-empty" title="No local products">
                Local products are catalog entries created in Boxtal that don't map to an external
                source.
              </EmptyState>
            }
          >
            <div data-testid="boxtal-catalog-locals-table">
              <CardTable
                rows={locals()}
                rowKey={(l) => l.id}
                columns={[
                  {
                    key: "sku",
                    header: "SKU",
                    role: "anchor",
                    cell: (l) => <span class="font-mono">{l.sku}</span>,
                  },
                  { key: "label", header: "Label", role: "secondary", cell: (l) => l.label },
                ]}
              />
            </div>
          </Show>
        </Card>
      </div>
    </div>
  )
}
