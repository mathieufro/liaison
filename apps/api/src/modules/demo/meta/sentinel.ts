// SPDX-License-Identifier: FSL-1.1-ALv2
//
// The constants that make the products world's Meta ads connection inert.
//
// The products world runs its paid social through the ads app. An org holding that world must
// never hold a real token for it and must never put a request on Meta's wire, so:
//
//   * the seeder installs a connection whose token is the literal sentinel below, a constant
//     with no secret in it and no token shape (no `EAA` prefix): a leak of the database leaks
//     nothing;
//   * every request carrying it is answered in-process by the stand-in (provider.ts) for an org
//     holding the world, refused for any other org, and never forwarded, whatever mode the box
//     runs in (`modules/demo/fixture-credential.ts`);
//   * nothing it answers can spend: every write is refused in Meta's own error shape.

/** The ads app, and its Meta connection, by the names the app declares. */
export const ADS_APP = "ads"
export const META_CONNECTION = "meta"
export const DEMO_META_IDENTIFIER = "demo-meta"

/** The stand-in for the access token. Not a credential, and recognisably not one. */
export const DEMO_META_SENTINEL_TOKEN = "liaison-demo-fixture-not-a-meta-token"

/** The world's ad account (`act_<digits>`), and the Page its ads run for. */
export const DEMO_META_AD_ACCOUNT = "act_1047382915"
export const DEMO_META_PAGE_ID = "102938475610"

/** Meta's Graph host: the only host the app calls for Meta. */
export const META_GRAPH_HOST = "graph.facebook.com"
