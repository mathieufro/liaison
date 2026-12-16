// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The demo's DHL Express connection: rates, label purchase, tracking and pickup
// cancel answered in-process for demo orgs, never put on the wire.
//
// The seeder installs the connection (on the demo instance only):
//
//   import { installDemoDhlConnection } from "~/modules/demo/dhl"
//   await installDemoDhlConnection({ orgId, createdByUserId: admin.userId })
//
// and the sandbox fetch bridge asks `maybeDemoDhlResponse` before any DHL
// request leaves the box.
export { installDemoDhlConnection } from "./connection"
export { maybeDemoDhlResponse } from "./responder"
