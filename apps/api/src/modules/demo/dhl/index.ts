// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The demo's DHL Express answers: a demo org's rates, label purchase, tracking
// and pickup cancel are answered in-process, never put on the wire. The sandbox
// fetch bridge asks `maybeDemoDhlResponse` before any DHL request leaves the box.
// Seeding a DHL connection into the demo world is not done here.
export { maybeDemoDhlResponse } from "./responder"
