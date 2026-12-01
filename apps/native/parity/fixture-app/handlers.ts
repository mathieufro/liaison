// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The parity fixture's tools: fixed, deterministic answers (no tables, no outside
// call), so every recorded expectation (expectations.json) holds on any server the
// seed engine installs it on. Writes echo what they were given.

type Params = Record<string, unknown>

const ITEMS = [
  { id: "item-1", name: "First fixture item", kind: "a" },
  { id: "item-2", name: "Second fixture item", kind: "b" },
]

const FOLDERS = [
  { id: "folder-1", name: "Inbox", parentId: null, position: 0 },
  { id: "folder-2", name: "Archive", parentId: null, position: 1 },
  { id: "folder-3", name: "2026", parentId: "folder-2", position: 0 },
]

export async function itemsListHandler() {
  return ITEMS
}

export async function itemsGetHandler(params: Params) {
  const item = ITEMS.find((i) => i.id === params.id)
  if (!item) throw Object.assign(new Error(`No fixture item ${String(params.id)}`), { status: 404, code: "not_found" })
  return item
}

export async function itemCreateHandler(params: Params) {
  return { id: "item-new", name: String(params.name ?? ""), kind: String(params.kind ?? "a") }
}

export async function itemArchiveHandler(params: Params) {
  return { id: String(params.id ?? ""), archived: true }
}

export async function kindOptionsHandler() {
  return [
    { value: "a", label: "Kind A" },
    { value: "b", label: "Kind B" },
  ]
}

export async function profileGetHandler() {
  return { label: "Fixture", threshold: 3 }
}

export async function profileSetHandler(params: Params) {
  return { label: params.label ?? null, threshold: params.threshold ?? null }
}

export async function serviceStatusHandler() {
  return { connected: true, warnings: [] as string[] }
}

export async function foldersTreeHandler() {
  return FOLDERS
}

export async function folderCreateHandler(params: Params) {
  return { id: "folder-new", name: String(params.name ?? ""), parentId: params.parentId ?? null }
}

export async function folderUpdateHandler(params: Params) {
  return { id: String(params.id ?? ""), name: String(params.name ?? "") }
}

export async function foldersReorderHandler(params: Params) {
  return { order: Array.isArray(params.order) ? params.order : [] }
}

export async function folderArchiveHandler(params: Params) {
  return { id: String(params.id ?? ""), archived: true }
}

export async function pagePingHandler() {
  return { pong: true }
}
