// SPDX-License-Identifier: FSL-1.1-ALv2
//
// A faked Shopify GraphQL boundary for stock receipts (inventory_receive and its prepare and
// check tools): it keeps stock per item and location and honours @idempotent the way the Admin
// API documents it (a key is remembered with its parameters and answer; the same key and
// parameters get the first answer and apply nothing; other parameters are refused; a
// changeFromQuantity that is not the stored quantity is refused). Shared by the app's own tests
// and the kernel's table sync tests, which run the real tool behind a rule.

export const ITEM = "gid://shopify/InventoryItem/7"
export const VARIANT = "gid://shopify/ProductVariant/70"
export const PRODUCT = "gid://shopify/Product/700"
export const LOC_A = "gid://shopify/Location/1"
export const LOC_B = "gid://shopify/Location/2"

export interface Level {
  available: number
  damaged: number
  on_hand: number
}

export interface AdjustAnswer {
  inventoryAdjustmentGroup: { id: string } | null
  userErrors: Array<{ field: string[]; message: string; code: string }>
}

export interface ShopFake {
  levels: Record<string, Level>
  locations: string[]
  tracked: boolean
  /** Idempotency cache: key -> fingerprint of the parameters + the answer given. */
  keys: Map<string, { fingerprint: string; answer: AdjustAnswer }>
  /** Every mutation request body sent. */
  mutations: Array<{ query: string; variables: Record<string, unknown> }>
  /** Every request body sent (queries included). */
  requests: Array<{ query: string; variables: Record<string, unknown> }>
  /** Number of adjustments actually applied. */
  effects: number
  /** Next mutation: apply it, then lose the answer (a transport failure after Shopify ran it). */
  loseNextAnswer: boolean
  /** Next mutation: refused before anything ran (no `data`, an access error). */
  refuseNextMutation: boolean
  /** Keys answered as still in progress. */
  busyKeys: Set<string>
  groupSeq: number
  /** Variants of PRODUCT (a product link resolves only when it has exactly one). */
  productVariants: number
}

export function newShop(over: Partial<ShopFake> = {}): ShopFake {
  return {
    levels: { [`${ITEM}@${LOC_A}`]: { available: 10, damaged: 0, on_hand: 10 } },
    locations: [LOC_A],
    tracked: true,
    keys: new Map(),
    mutations: [],
    requests: [],
    effects: 0,
    loseNextAnswer: false,
    refuseNextMutation: false,
    busyKeys: new Set(),
    groupSeq: 0,
    productVariants: 1,
    ...over,
  }
}

export function adjust(shop: ShopFake, input: Record<string, unknown>, key: string): AdjustAnswer {
  const fingerprint = JSON.stringify(input)
  if (shop.busyKeys.has(key)) {
    return {
      inventoryAdjustmentGroup: null,
      userErrors: [{ field: [], message: "in progress", code: "IDEMPOTENCY_CONCURRENT_REQUEST" }],
    }
  }
  const seen = shop.keys.get(key)
  if (seen) {
    if (seen.fingerprint === fingerprint) return seen.answer
    return {
      inventoryAdjustmentGroup: null,
      userErrors: [
        {
          field: [],
          message: "The same idempotency key cannot be used with different operation parameters.",
          code: "IDEMPOTENCY_KEY_PARAMETER_MISMATCH",
        },
      ],
    }
  }
  const name = input.name as "available" | "damaged"
  const changes = input.changes as Array<Record<string, unknown>>
  let answer: AdjustAnswer
  const stale = changes.some((c) => {
    const level = shop.levels[`${c.inventoryItemId}@${c.locationId}`]
    return !level || level[name] !== c.changeFromQuantity
  })
  if (stale) {
    answer = {
      inventoryAdjustmentGroup: null,
      userErrors: [
        {
          field: ["input", "changes", "0", "changeFromQuantity"],
          message: "The changeFromQuantity argument no longer matches the persisted quantity.",
          code: "CHANGE_FROM_QUANTITY_STALE",
        },
      ],
    }
  } else {
    for (const c of changes) {
      const level = shop.levels[`${c.inventoryItemId}@${c.locationId}`] as Level
      level[name] += c.delta as number
      level.on_hand += c.delta as number
      shop.effects += 1
    }
    shop.groupSeq += 1
    answer = {
      inventoryAdjustmentGroup: { id: `gid://shopify/InventoryAdjustmentGroup/${shop.groupSeq}` },
      userErrors: [],
    }
  }
  shop.keys.set(key, { fingerprint, answer })
  return answer
}

export function respond(
  shop: ShopFake,
  query: string,
  variables: Record<string, unknown>,
): unknown {
  if (query.includes("ReceiveProductItem")) {
    if (variables.id !== PRODUCT) return { data: { product: null } }
    const nodes = Array.from({ length: shop.productVariants }, (_, i) => ({
      id: i === 0 ? VARIANT : `${VARIANT}${i}`,
      inventoryItem: { id: i === 0 ? ITEM : `${ITEM}${i}` },
    }))
    return { data: { product: { id: PRODUCT, title: "Kit", variants: { nodes } } } }
  }
  if (query.includes("query ReceiveLocations")) {
    return {
      data: {
        locations: {
          nodes: shop.locations.slice(0, 2).map((id) => ({ id, name: `Store ${id.slice(-1)}` })),
        },
      },
    }
  }
  if (query.includes("ReceiveVariantItem")) {
    return { data: { productVariant: { id: VARIANT, inventoryItem: { id: ITEM } } } }
  }
  if (query.includes("query ReceiveItem")) {
    return {
      data: {
        inventoryItem: { id: variables.id, tracked: shop.tracked },
        locations: {
          nodes: shop.locations.slice(0, 2).map((id) => ({ id, name: `Store ${id.slice(-1)}` })),
        },
      },
    }
  }
  if (query.includes("ReceiveLevel")) {
    const level = shop.levels[`${variables.id}@${variables.loc}`]
    return {
      data: {
        inventoryItem: {
          inventoryLevel: level
            ? {
                quantities: [
                  { name: "available", quantity: level.available },
                  { name: "damaged", quantity: level.damaged },
                ],
              }
            : null,
        },
      },
    }
  }
  if (query.includes("InvLevelNamed")) {
    const level = shop.levels[`${variables.id}@${variables.loc}`] as Level
    return {
      data: {
        inventoryItem: {
          inventoryLevel: { quantities: [{ name: "available", quantity: level.available }] },
        },
      },
    }
  }
  if (query.includes("mutation")) {
    shop.mutations.push({ query, variables })
    if (shop.refuseNextMutation) {
      shop.refuseNextMutation = false
      return { errors: [{ message: "Access denied", extensions: { code: "ACCESS_DENIED" } }] }
    }
    const data: Record<string, unknown> = {}
    // Every aliased field carries its own @idempotent key; one per quantity name.
    for (const m of query.matchAll(
      /(\w+): inventoryAdjustQuantities\(input: \$(\w+)\) @idempotent\(key: \$(\w+)\)/g,
    )) {
      data[m[1] as string] = adjust(
        shop,
        variables[m[2] as string] as Record<string, unknown>,
        variables[m[3] as string] as string,
      )
    }
    if (query.includes("inventoryAdjustQuantities(input: $input)")) {
      data.inventoryAdjustQuantities = adjust(
        shop,
        variables.input as Record<string, unknown>,
        variables.key as string,
      )
    }
    if (shop.loseNextAnswer) {
      shop.loseNextAnswer = false
      throw new Error("socket hang up")
    }
    return { data }
  }
  throw new Error(`unexpected query ${query.slice(0, 60)}`)
}

/** The parts of an AppContext that reach Shopify: the install, the connection, the transport. */
export function shopContextParts(shop: ShopFake) {
  return {
    db: {
      findMany: async (entity: string) =>
        entity === "install_metadata"
          ? [
              {
                id: "i1",
                shopDomain: "demo.myshopify.com",
                connectionId: "ca1",
                apiVersion: "2026-04",
              },
            ]
          : [],
      findOne: async () => null,
    },
    connections: {
      shop: {
        getAccounts: async () => [
          {
            id: "ca1",
            ownerType: "org" as const,
            ownerId: null,
            identifier: "demo.myshopify.com",
            displayName: null,
          },
        ],
        getToken: async () => "test-token",
      },
    },
    fetch: async (_url: string, init?: { body?: string }) => {
      const body = JSON.parse(init?.body ?? "{}") as {
        query: string
        variables: Record<string, unknown>
      }
      shop.requests.push(body)
      return {
        status: 200,
        headers: {},
        body: JSON.stringify(respond(shop, body.query, body.variables)),
      }
    },
  }
}
