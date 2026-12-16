---
title: Connect your Shopify store
description: "Connect a Shopify store over OAuth, browse orders, customers, products and markets, and see which agent tools change the store only after approval."
screenshot: "assets/screens/store.webp"
screenshotAlt: "The Shopify app home with the shop name, low inventory items and a list of unfulfilled orders past their SLA."
---

The Shopify app brings your store's orders, customers, products, markets, draft orders, refunds, fulfillments and returns into Liaison. Reading is open to anyone with the read scopes. Changes to the store are made by agents and wait for a person's approval.

## Connect the store

You need the store's `your-store.myshopify.com` domain. A free development store works for testing.

### When your server provides the Shopify app

Some servers bring one Shopify app for every workspace (set by whoever runs the server, see [Connect apps](../connecting-apps.md)). Then there is no app to create: ask the agent to connect Shopify, or open **Settings › Shopify › Store connection**, click **Connect**, fill in **shop** and approve. If you want your workspace to use its own Shopify app instead, give its client ID and secret in the form card or the connect dialog: your own app replaces the server's.

For whoever runs the server: an instance Shopify app (`SHOPIFY_APP_CLIENT_ID` / `SHOPIFY_APP_CLIENT_SECRET`) must use **custom distribution**. An app distributed through the Shopify App Store must answer Shopify's mandatory compliance webhooks (`customers/data_request`, `customers/redact`, `shop/redact`), and Liaison does not implement them yet. Each store's webhook is accepted only for the organization that has that store connected.

### Create the Shopify app with the agent

Ask the agent to set up Shopify. It creates nothing for you to install: it walks you through creating the app in the Shopify Dev Dashboard, with the values computed for your instance (`kernel__shopify_setup`, or `liaison guide shopify` on the command line). There is no app review and no CLI. One step at a time:

1. Sign in to `dev.shopify.com/dashboard` with the store owner's account (or a staff account that can manage apps), click **Create app** and name it.
2. In the new version, enter the **App URL** (`https://<your-liaison-host>`), the **Redirect URL** (`https://<your-liaison-host>/api/connections/callback`), then the **Scopes**, as given, and leave **Optional scopes** empty. The scopes include `read_all_orders`. Turn **Embed app in Shopify admin** off and **Use legacy install flow** off (Shopify-managed installation: a store gets exactly the scopes of the released version), set the webhooks API version to the one given, and click **Release**.
3. Full order history needs nothing more: an app your store's own organization creates in the Dev Dashboard gets `read_all_orders` without a review by Shopify. Only if **Release** fails on `read_all_orders` (the app belongs to a Partner organization), remove it from the scopes, release again, and request it: in the Partner Dashboard (partners.shopify.com), open **Apps**, then the app, then **API access requests**, then **Read all orders**. Shopify asks why the app needs orders older than 60 days: paste the answer the agent gives you (below). Go on without waiting for the approval.
4. On the app's Home, in its **Distribution** card, choose **Custom distribution**, enter your store's domain and open the install link.
5. Copy the app's client ID and secret from its settings into the form card the agent shows you. The secret also verifies Shopify's webhooks.
6. When `read_all_orders` stayed in the scopes, the agent turns on **Full order history** first (an approval card), then posts the **Connect** card: connect the store and approve, and it grants all orders on the first connect.
7. Only after a Partner Dashboard request: until Shopify approves it, Liaison sees the last 60 days of orders. Once it has, add `read_all_orders` back to the scopes, click **Release**, and tell the agent. It turns on **Full order history** and posts the **Connect** card again: reconnect the store and approve.

### Create the Shopify app with the Shopify CLI

If you prefer the Shopify CLI, ask the agent for the app configuration file instead (`kernel__shopify_app_toml`). It posts a `shopify.app.toml` built from the Shopify app's own scopes and your instance's `BASE_URL`, with these steps. The file uses Shopify-managed installation (`use_legacy_install_flow = false`) and has no `optional_scopes`: Shopify grants each store exactly the scopes listed under `[access_scopes] scopes`, whatever the connect asks for.

1. Save the file in an empty folder as `shopify.app.toml`. It arrives as `shopify-app.toml`, and the Shopify CLI reads only the first name.
2. Install the Shopify CLI: `npm install -g @shopify/cli@latest`.
3. Run `shopify auth login` yourself, in your own terminal: it opens the browser to sign in. Sign in with the account that owns the store and choose the store's own organization. The agent never runs this login for you.
4. In that folder, run `shopify app config link` and choose to create a new app. Give the agent the `client_id` the CLI wrote into the file: it posts the file again with the ID inside, because linking can replace the file's URLs. Save it in place of the old one.
5. Run `shopify app deploy`. Shopify now has the permissions Liaison asks for and its callback.
6. Then continue with steps 3 to 6 above. Once Shopify approves **Read all orders**, tell the agent: it turns on **Full order history** and posts the file again, now with `read_all_orders` in its scopes. Replace the file, run `shopify app deploy`, then reconnect the store and approve.

To add a scope later (a newer Liaison asks for one, and **Permissions update required** appears), ask the agent for the file again, or add the scope to `[access_scopes] scopes` yourself, run `shopify app deploy`, then click **Reconnect** and approve. A reconnect alone never adds a scope the released configuration lacks.

The file has no webhook subscriptions: Liaison subscribes to the store's webhooks itself when the store connects. Disconnecting the store deletes those subscriptions, and so does a reconnect for any left from an earlier connection of the same workspace; subscriptions of other workspaces or other servers on the store are left alone. A template of the file ships as `bundled-apps/shopify/shopify.app.toml.example`.

### Create the Shopify app by hand

1. In the Shopify Dev Dashboard, create an app and note its client ID and secret.
2. Add `https://<your-liaison-host>/api/connections/callback` to the app's redirect URLs. It must match your instance's `BASE_URL` exactly, or Shopify answers `redirect_uri_mismatch`. List every scope Liaison needs in the app's scopes, leave optional scopes empty and turn **Use legacy install flow** off: Shopify grants a store only the scopes of the released version.
3. In Liaison, open **Settings › Shopify › Store connection** and click **Connect**.
4. If the app has no OAuth client yet, fill in **Client ID** and **Client secret**. When a client is already configured, the dialog asks for none.
5. Fill in **shop** with your store domain. `acme` and `acme.myshopify.com` both work.
6. Click **Connect via OAuth** (just **Connect** when a client is already configured), review the Admin API permissions on the Shopify screen and approve them. Shopify sends you back and the connection is made. No token is copied by hand.
7. Request **Read all orders** in the Partner Dashboard, as in step 3 above. Once Shopify has approved it, tell the agent: it turns on **Full order history** (`fullOrderHistory`) for you (an approval card in the app; with a coding agent, `apps[].settings.fullOrderHistory: true` and `liaison config apply`). Add `read_all_orders` to the app's scopes and release that version, then reconnect the store and approve.

Connect the store for the whole organization, not as a personal account. A personal connection returns `not_connected` to everyone else and to agents acting for someone else. See [Connect apps](../connecting-apps.md).

### Connect with a store's access token

A store whose custom app gives you an Admin API access token (`shpat_…`) can connect without the OAuth round trip, from the server's command line: `liaison connect shopify/shop --token-env SHOP_TOKEN --account your-store`, with the token in the `SHOP_TOKEN` environment variable (`--client-secret-env` for the app's secret, which signs its webhooks). The token is stored like an OAuth grant and never printed. The customer backfill and scope-seed jobs can then be run at once with `liaison app run-job shopify <job> --wait`. See the [provisioning CLI](../provisioning-cli.md). The customer backfill works in several runs of its job: it asks Shopify for an export of the customers, comes back for it a little later, then imports the customers a few hundred at a time, so `--wait` returns after its first run while the backfill carries on; the Shopify settings show how far it got.

### Full order history

Liaison needs the store's full order history for support, invoicing and imports. Shopify shows an app only the last 60 days of orders until the app holds `read_all_orders`, a protected permission. An app the store's own organization creates in the Dev Dashboard gets it by listing it in its scopes; a Partner organization's app needs Shopify's approval first. The configuration file lists it only once **Full order history** is on, so `shopify app deploy` and the connect work while the approval is pending. Because Shopify grants a store only the scopes of the released configuration, full order history takes these steps: Shopify approves `read_all_orders` for the app, you turn on **Full order history**, the agent hands you the file again (it now lists `read_all_orders`), you run `shopify app deploy`, then you reconnect the store. Liaison also asks for it when the store being reconnected already holds it.

The answer to paste in Shopify's form, in English for Shopify's reviewers:

> Liaison is a support, operations and invoicing workspace for the merchant's own store, installed only on their store (custom distribution). It needs the store's complete order history to: answer customer support requests about orders of any age (warranty claims, returns, repairs and order questions often concern purchases made months or years ago); issue credit notes, refunds and corrected invoices that must reference the original order, whatever its date, as accounting and tax rules require; import the merchant's past orders when they first set up the workspace, so customer histories and reports are complete from day one. Order data is used only inside the merchant's own workspace and is never shared with third parties.

While the store's grant lacks `read_all_orders`, **Attention** shows an item: request it from Shopify, then turn on **Full order history**, add it to the Shopify app's configuration and release it, and reconnect. Once the setting is on, the item asks you to add it to the configuration, release it and reconnect. If Shopify refuses the release (`shopify app deploy` or **Release**) because of `read_all_orders`, the approval is not through yet: turn **Full order history** off, and try again once Shopify confirms.

When your server provides the Shopify app, its operator requests the access for that app; you only connect.

When the agent searches orders in a date window, the window is on each order's placed date (`processedAt`), which differs from its creation date for an imported or backdated order. An order can then be missing from a window although its number falls between two orders shown, so the agent looks a neighbouring order up by its number before calling it the previous one.

Order searches also take an order-total window (`total_min`, `total_max`, in the store currency, on the order's current total after refunds), and product-variant searches take the product's status (`product_status`, for example only `ACTIVE` to leave out archived and draft products) and a minimum stock across locations (`min_quantity`). Shopify applies these filters itself, so a page of results is never thinned out afterwards (the tool sends the status in lower case, the only form Shopify matches). Each variant found shows its product's status. A search parameter the tool does not know is refused with an error that names it.

`stock_by_code` answers "how many units of a product do we have, and how many can we still sell". It adds up every variant whose SKU reads as the same product code (the organization's product code rules, the same codes every app shows), archived products included, over every location: `on_hand` (units on the shelf), `committed` (units promised to open orders) and `available` (Shopify's sellable units: on hand minus committed, and minus units held as damaged, reserved, safety stock or quality control). Each code also lists its stock per location (a marketplace stock such as Amazon FBA, kept as a Shopify location of its own, is one of them), its variants, and its canonical variant: the one variant of an active or unlisted product, or none when several qualify (they are listed). SKUs marked with the product attribute `stock_exclude` (demo or replacement units) are counted apart, never in the totals. A variant with no SKU, or whose SKU no code rule names, is listed under `unmapped` rather than guessed into a code. If Shopify or the code lookup fails, the read fails: it never answers partial totals. It reads up to 1,000 variants (archived ones count too); a larger shop is refused at once, before any stock is read, and is a dashboard source (rows `rows`, matched on `code`).

Orders sell each product through its canonical variant, the one stock is counted on. A draft order line on a variant whose product code has another canonical variant (a legacy or archived listing) is refused, naming the variant to use; a line may instead name its product by `code` or by `sku` alone, and it becomes the canonical variant (a code sold by several active products is refused with the list). Demo and replacement units (`stock_exclude`) are sold as themselves. Orders made elsewhere (the storefront, the Shopify admin, a marketplace connector) are checked when they arrive or change: an order with such a line raises one attention item, naming each line, the variant it should sell and the fix, and the item clears once the order is corrected, shipped or cancelled. `orders_noncanonical_lines` lists the open orders with such lines. `order_edit_swap_variant` (approval) fixes one: it moves the line's units that have not shipped onto the canonical variant (or a variant you name) through a Shopify order edit, at the unit price the customer pays, so the order total does not change. It checks the edited total before committing and refuses a cancelled or closed order, a line with nothing left to ship, a variant that sells below the price kept, or an order Shopify cannot edit (its message is quoted). Shipped units stay on the old line; the units that move go back to the old variant's stock and are reserved on the new one, so the product code's stock counts them once; the customer gets no email. When the order discount does not divide evenly by the units, the new variant goes on two lines one cent apart, so the total stays exact. `order_edit_swap_variant_preview` runs the same edit without committing it: it opens a real order edit session in Shopify (never committed), so it needs the same `shopify:orders:write` access as the swap and cannot be a dashboard source. The approval card shows its figures; staging the swap only reads the order, and the edit is checked again when the swap runs. Liaison records each swap in its own storage (never on the order, where a buyer or another app could write), and Invoicing reads a recorded swap whose units moved exactly as recorded as no billable change (no credit note, no reissue); Boxtal packs the new line once. The swap needs the `write_order_edits` permission: a store connected before shows **Permissions update required** until it is reconnected.

If **Permissions update required** appears in the settings, the connection was approved before the app asked for a newer permission, and Shopify limits what the tools can see (for example order history older than 60 days). Shopify grants only the scopes of your Shopify app's configuration, so **Reconnect** alone cannot add it: first add the missing scopes to the configuration (download the current `shopify.app.toml` from the setup guide, or add them to `[access_scopes] scopes`) and run `shopify app deploy` (in the Dev Dashboard: add them to the **Scopes** and click **Release**), then click **Reconnect** and approve. A store connected before the app asked for the locations permission (`read_locations`) is one: until it reconnects, `locations_list` and the stock-per-location reads are refused.

## Browse the store

Open **Shopify** in the activity bar.

- **Home** shows **Recent orders** and three attention cards: **Low inventory**, **Unfulfilled past SLA** and **Pending returns**.
- **Orders** lists orders with a search box and the filters **All**, **Open**, **Unfulfilled**, **Cancelled**, **Refunded** and **Drafts**. When [Invoicing](invoicing.md) is installed, an order's invoice number shows on its row. Click it to open the invoice.
- **Has items to ship** narrows the orders list to orders with at least one item that needs shipping. It hides software-only orders and drafts, and works together with the other filters.
- **Items** sums up each order's cart with your product short codes, for example `1×E2, 2×FS`. A product with no short code shows under its name, for example `1× Carry strap` (a long name is cut short: hover it to read it whole). An order with more lines than the list reads ends with `+N more`. Short codes are kept per SKU in Liaison's product attributes (a shipping app such as [Shipping](shipping.md) fills them from its shipping profiles, or an agent sets them with `product_attributes_upsert`).
- **Tags** shows each order's Shopify tags.
- **Customers**, **Products** and **Markets** are searchable lists.

Click a row to open its detail. Each detail has **Open in Shopify ↗** to jump to the same record in the Shopify admin. Links to the Shopify admin open in a new tab, and an invoice number opens the invoice in its own Invoicing tab.

To change anything in the store (a refund, a fulfillment, a stock count, a discount), ask an agent. Its change waits for your approval, see below.

A fulfillment is checked against Shopify again when it is approved. If the parcel was already fulfilled in the meantime with the same tracking number (by Boxtal, by another approval or by hand in Shopify), the approval completes without sending anything a second time, and the customer gets no second email. If the order changed in another way, the approval fails with the reason, for example a fulfillment order that is now closed, and nothing is sent. An agent cannot stage a fulfillment the order already has.

## Map Liaison users to Shopify staff

**Settings › Shopify › Diagnostics and mappings** (needs `shopify:admin:identity-map`) shows **Sync diagnostics** and **Identity mappings**.

1. Find the Liaison user in **Identity mappings**.
2. Click **Map manually**, type the **Shopify staff id** and click **Save**.
3. To undo a manual mapping, click **Remove override**.

## Choose who gets Shopify's shipping email

**Settings › Shopify › Shipping emails › Send Shopify's shipping email to** (`customerShippingEmail`) decides whether Shopify emails the customer, with the tracking, when an order is fulfilled from Liaison: by an agent, by Boxtal's Packed tick or by a carrier scan.

| Option | Who gets the email |
| --- | --- |
| **As each fulfillment asks** (the default) | Whoever the fulfillment asks for. Boxtal's tick and carrier scans ask for none. |
| **Retail orders only (never B2B)** | Retail customers. B2B buyers never do. When Liaison cannot read the order or the settings, no email is sent. |
| **Every order** | Every customer. |
| **No order** | Nobody. |

An order is B2B when the order itself says so: it is placed for a Shopify B2B company (a company or one of its locations), or it carries one of the **B2B order tags** (`b2bOrderTags`: comma separated, not case sensitive, `B2B` when unset). For older orders from a store that once sold wholesale through separate sku variants, a line item's sku ending with one of the **B2B sku suffixes** (`b2bSkuSuffixes`, for example `-B2B`) also makes the order B2B. Order search results carry the same verdict on each order (`b2bOrder`). Under **Retail orders only** and **Every order**, a customer gets one shipping email per fulfillment, and it carries the tracking: a fulfillment created without a tracking number sends nothing, the tracking update that gives it its first number sends the email, and a later change of number, carrier or link never emails again. The agent's result says whether Shopify emailed the customer, and the approval card says what will happen: **Customer will be notified: retail order**, **Customer will not be notified: B2B order**, **Customer will not be notified: no tracking number yet**, **Customer will not be notified: the fulfillment already has a tracking number**, or that the notification is decided at execution when the order cannot be read before approval. With a coding agent, set them under `apps[].config` and run `liaison config apply`.

## Quotes and paid orders

With Invoicing installed and a shop mapped to an issuer profile, a Shopify draft order and an Invoicing quote are the same object, and a paid order issues its invoice automatically. A refund or cancellation in Shopify issues the matching credit note. See [Issue invoices and quotes](invoicing.md).

The store reports each new order to Invoicing as a sale (`revenue-stream@1`): it keeps the order as the webhook delivered it and Invoicing reads it from there, so the invoice is made from exactly what the buyer paid. With tax-inclusive prices, each line's amount excluding VAT is its price less the tax Shopify reported on it, so the invoice totals the order to the cent. When a customer's data is deleted in Shopify, the orders kept for them are deleted too.

`draft_orders_get` and `orders_get` return the B2B company behind a draft order or order (`purchasingCompany`: company name, location addresses, tax registration number, tax exemption, contact email), so its quote or invoice is addressed to the company. `orders_get` also returns the order's `taxesIncluded`. Each order line in `orders_search` and `orders_get` carries how many units are still on the order (`currentQuantity`), how many are not fulfilled yet (`unfulfilledQuantity`) and whether it needs shipping (`requiresShipping`).

With Invoicing mapped to the shop, `draft_orders_create` and `draft_orders_complete` refuse an order Invoicing could not invoice, before any approval is filed. The error (`NOT_INVOICEABLE`) names each fix:

- The customer has no email. Invoicing sends the invoice to the email on the Shopify customer record, so an email on the draft order alone is not enough. Add it with `customers_update`.
- The order has no postal address. Set a billing or shipping address on the draft order.
- The buyer is in another EU country and the order charges no VAT, with no VAT number. Add the buyer's VAT number to the draft order as a custom attribute named `VAT number` (on an order that already exists, with `order_update`). For a consumer, remove the tax exemption instead.
- A reverse charge or export sale is charged VAT (checked when completing). Set `taxExempt` on the draft order.

A draft order made in the Shopify admin is checked too when it is completed through Liaison. Without Invoicing, or with Invoicing mapped to another shop, nothing changes.

## B2B draft orders for a company

When the store sells to companies (Shopify B2B), the agent places a draft order for a company location rather than for a customer. `companies_search` and `companies_get` read a company: its locations with their addresses, tax settings and catalogs, and its contacts with the locations each may order for. `draft_orders_create` then takes `purchasingEntity.purchasingCompany` (`companyId`, `companyLocationId`, `companyContactId`) and plain lines (a variant and a quantity). Shopify prices each line from the catalogs that apply to the location, adds or exempts tax from the location's tax settings, and the location's addresses fill the draft. The catalogs that apply to a location are those assigned to it directly (Shopify Plus) and those of every active B2B market whose conditions include the location (any plan). A region market's catalog never counts. `companies_search` and `companies_get` mark each catalog `direct` or `market:<market name>`.

Before any approval is filed, a B2B draft is refused when:

- The buyer is a company contact but the draft names no company location (`B2B_COMPANY_REQUIRED`). The error lists the companies and locations found.
- The contact holds no role at that location (`B2B_CONTACT_NO_ROLE`).
- A line's product has no fixed price in any catalog of the location (`B2B_NO_CATALOG_PRICE`). Set one in the catalog's price list. When the catalogs or the markets cannot be read in full, the draft is refused too (`B2B_CATALOG_UNREADABLE`).
- A line or the order carries a discount, a custom price or a price override without a reason (`B2B_PRICE_NOT_CATALOG`).

A real exception (a demo unit, a warranty replacement, a gift, an approved agreement) sets the line's `priceOverride` with a `priceException` reason and a note. The reason is saved on the line as a `Price exception` attribute, so the approval card and the order both show it. A B2B line price never becomes a discount. The approval card shows the company, the location and, for each line, whether the catalog or an exception sets its price. `draft_orders_update` follows the same rules. The store must grant the `read_companies` scope: after an upgrade, deploy the app configuration again and Reconnect.

`draft_orders_get` also returns the custom attributes of the order and of each line, where a price exception's reason shows.

An order read shows the tax it charged, whether it was tax exempt, the B2B company that bought it, its billing address with the company, and the buyer's VAT number from its custom attributes as they are now, and a customer read shows whether the customer is tax exempt and the companies they buy for. Invoicing reads these to tell a business customer in another EU country from a consumer. An order found by `orders_search` also carries what the customer paid for shipping (its shipping line after shipping discounts, in the order's currency), which the [Shipping](shipping.md) worklist shows beside a carrier quote. Its answer also names the shop it read (`shopDomain`), so Invoicing can check an order is the issuer profile's shop before it links a document to it. `orders_search` and `customers_search` take an optional `timeout_ms` (500 to 10000): a caller on a time budget, such as that check, gets an error at once when Shopify is slow or rate limits it, instead of waiting.

## Set shipping rates at checkout

Shopify's own rates take one condition each (a weight or a price range) and cannot count items or leave out products. Liaison can answer Shopify's rate request at checkout instead, as a carrier service, and apply your rules to the prices of your Shopify shipping profile: the buyer sees one normal rate per service, such as "Free shipping 0.00", never a discount line.

The store needs carrier-calculated shipping: the Advanced plan or higher, or the feature added to its plan by Shopify Support. After an upgrade that adds this feature, deploy the Shopify app configuration again (it now asks for `read_shipping` and `write_shipping`) and click **Reconnect**.

1. Keep your prices in Shopify. In a shipping profile, give each service (for example Standard and Express) one rate per zone and per weight or price range, all with the service's name. They can be inactive, so that checkout shows only Liaison's rates.
2. Ask an agent to set the rules (`shipping_rules_set`, waits for approval; the approval card lists each rule's conditions and what it does). For example: free shipping in Europe from 2 items and 100 in shop currency; a single small accessory capped at 5.00; free shipping elsewhere from 150 USD or 20000 JPY unless the cart holds a bulky item.
3. Check them on a few carts with `shipping_rates_preview`: it gives each service's rate, the grid price, the zone and which rule fired, or why each rule did not.
4. Ask the agent to register the carrier service (`carrier_service_register`, waits for approval). Shopify then asks `<your server>/webhooks/<organization id>/shopify/carrier-rates` for the rates of every checkout. Its answer lists the zones that offer the service, including those Shopify added by itself. `carrier_service_status` shows whether it is registered and in which zones it is offered. It finds the service by the id the registration remembered, or by its callback address; when Shopify reads that address back empty, by its name. When Shopify refuses (for example the store's access lacks `read_shipping`), both tools give Shopify's reason and what to do. When the server's public URL cannot be read from the store's webhook subscriptions, the agent asks you for it before it asks for approval.

### How rates are computed

For each service, Liaison takes the zone that names the destination country (else the zone for the rest of the world), then the cheapest range that fits the cart's weight and subtotal. Then it tries the rules in order: the first rule for that service whose conditions all hold changes the price, and no later rule is tried. A service with no price for the cart is not offered.

A rule can check:

- the destination: countries, the rest of the world (any country no rule names), excluded countries, provinces, postal code prefixes;
- the number of items, shipped items only unless `countNonShipping` is on;
- the subtotal, in shop currency or per buyer currency (`perCurrency`, for example `{ "USD": 150 }`);
- the weight of the shipped items;
- the lines: at least one, none, or only lines of given products, variants, SKUs or product tags;
- customer tags to leave out (for example wholesale buyers).

It then makes the rate free, sets a fixed price, caps it, takes a percentage off, adds a surcharge or hides it, and can rename it, describe it and give a delivery estimate in days. A policy can also hold its price grid itself instead of reading Shopify's, and give one sales channel its own grid or rules.

Shopify sends prices in the shop's currency, converted at its exchange rate, and does not say the buyer's currency. A market's price list does not follow that rate, so a per-currency bound compares the cart's subtotal at the market's own prices: Liaison reads the price of each product in the destination country from Shopify, adds them up in the buyer's currency, and never converts the prices Shopify sent. When a product has no price for the destination, the per-currency bound does not hold (the grid price applies) and a warning is logged. When the buyer's currency cannot be read at all, only the shop-currency bound counts. A shop-currency bound compares the prices Shopify sent. `shipping_rates_preview` reads the prices the same way, so it answers what checkout answers; to try a cart without Shopify, give `presentment_currency` and `presentment_subtotal` (the lines at the buyer's prices). The subtotal is the cart's merchandise before discounts, as Shopify sends it. Shopify may leave lines that need no shipping (digital goods) out of the request: they then count in the subtotal but not as items.

### Count digital lines Shopify leaves out

Shopify's rate request lists only the lines that need shipping, so a rule such as "free from 2 items" does not see a licence or a download in the cart. A storefront you build (a headless one, for example) can describe those lines on every line that needs shipping, as line item properties. A name starting with `_` keeps the property hidden at checkout:

| Property | Value |
| --- | --- |
| `_nonshipping_items` | The number of units of the lines that need no shipping, for example `1` |
| `_nonshipping_subtotal` | Their subtotal in the cart's currency, with a dot for decimals, for example `79.00` |

Only rules with `countNonShipping` read them: the units count as items and the subtotal is added to the subtotal the rule compares: as written for a per-currency bound, converted to the shop's currency at Shopify's exchange rate for a shop-currency bound. When that rate cannot be read, the subtotal is left out of the shop-currency comparison and the units still count. When Shopify's own subtotal already covers those lines, Liaison takes the larger of the two, so a line never counts twice. A missing or unreadable value counts as 0 and is logged. To use other names, set `cartHints` in the policy: `{ "nonShippingItems": "<name>", "nonShippingSubtotal": "<name>" }`. `shipping_rates_preview` takes the same `properties` on its lines; a preview that lists a line with `requires_shipping: false` itself ignores them.

Each rate request leaves one log line, without personal data: the destination country, the number of lines and units, the hints read, the rule that fired for each service (or the grid price) and how long the answer took.

If anything fails after the grid is known (Shopify does not answer, a rule cannot be read), checkout gets the grid price, never a rule's. With no rules set, or no grid, Liaison answers an error and Shopify shows its backup rates. Liaison reads the shipping profile again at most every 5 minutes and keeps the last copy for when Shopify does not answer.

## Sales channel contract

Shopify holds the one stock every sales channel draws from. An app that sells on another channel (a marketplace such as Amazon) follows this contract so a sale there lowers the same stock:

1. It reads its products by code: each SKU goes through `kernel:product_codes_resolve`, and `stock_by_code` gives what can be sold per code (per location too), the figure the app pushes to its listings.
2. It records each order it receives with `orders_mirror_external` (`channel`, `externalOrderId`, `lines` of `code` or `sku` with `qty`, `unitPrice` and `currency`, optional `customer` and `shippingAddress`, `fulfilledBy`, and `taxesIncluded`). Prices are what the buyer paid on the channel. `taxesIncluded` says whether they include tax (EU marketplaces price VAT-inclusive), and each line may carry its `taxLines` (`title`, `rate` as a fraction, `amount`) as the channel reports them. A line in another currency than the shop's needs its price in the shop's currency (`shopUnitPrice`) or the call's `exchangeRate`, otherwise it is refused with `CURRENCY_RATE_NEEDED`: Shopify records both amounts. Each line becomes the canonical variant of its code; an ambiguous or unknown code is refused. The Shopify order is tagged `liaison-mirror`, `channel:<channel>` and `external:<externalOrderId>`, and is looked up by those tags first: sending the same order again returns the order already made. Two calls for the same order at the same moment never make two orders: the first takes a claim in the app's own store before it creates, the other is refused with `MIRROR_IN_PROGRESS` (retryable) and its retry returns the order the first one made. A claim left by a call that died is taken over after 10 minutes, once Shopify shows no order with those tags. It is recorded as paid, sends the customer nothing, and takes the stock even when the shop shows none (the sale already happened). It also carries `fulfilled-by:merchant` or `fulfilled-by:marketplace`. Invoicing does not invoice a mirrored order unless the channel is listed in its `invoiceChannels` setting (the marketplace invoices its buyer). An order counts as mirrored only when this tool recorded it in the app's own store: the tags alone, which staff or another app could write, do not make an order a channel's. Boxtal lists a merchant-fulfilled one on the shipping worklist and ships it on a proforma at the sale value when there is no invoice (prices the order records as tax-inclusive are declared as such, so the proforma adds no tax on top); a marketplace-fulfilled one never reaches the worklist.
3. An order the merchant ships (`fulfilledBy: "merchant"`) is an open order like any other. An order the marketplace ships from its own stock (`"marketplace"`) is recorded as already fulfilled from the marketplace's location: create that location in Shopify and set the Shopify app setting `channelLocations` to `<channel>=<location id>` (several separated by commas, for example `amazon=gid://shopify/Location/123`). Without it such an order is refused with that fix.
4. When the channel cancels an order, `orders_mirror_external_cancel` (`channel`, `externalOrderId`) cancels the Shopify order and puts its units back in stock, with no refund in Shopify and no email. Cancelling twice answers that it is already cancelled. A cancellation that arrives while the order is still being mirrored is answered `MIRROR_IN_PROGRESS` (retryable) and recorded: the mirror cancels the order as soon as it exists, or makes none. A cancellation for an order never mirrored is refused (`NOT_MIRRORED`) and recorded too, so a late mirror of it makes no order.

Both tools are for apps (they need `shopify:orders:write`) and are not offered to agents. They are not behind an approval: a person who holds `shopify:orders:write` can call them from a tool route, and an installed app allowed to call them (`cross_app_calls`) can too, so each makes a paid order that takes stock. Grant that scope accordingly. A mirror is refused when the shop already receives that channel's orders through another connector (an order whose source is the channel, or one carrying the external id that the tool did not make): two connectors would take the stock twice.

## Scopes

| Scope | What it allows |
| --- | --- |
| `shopify:orders:read` / `shopify:orders:write` | Read orders and abandoned checkouts / update tags, notes, cancel |
| `shopify:draft-orders:read` / `shopify:draft-orders:write` | Read / create, change, send and complete draft orders |
| `shopify:refunds:create` | Refund an order |
| `shopify:returns:read` / `shopify:returns:write` | Read / open, approve, decline, refund and close returns |
| `shopify:fulfillments:read` / `shopify:fulfillments:write` | Read / create, cancel and update fulfillments |
| `shopify:locations:read` | List fulfillment locations |
| `shopify:customers:read` / `shopify:customers:write` | Read / update customers, tags and marketing consent |
| `shopify:products:read` / `shopify:products:write` | Read / change products and variants, publish and unpublish |
| `shopify:inventory:read` / `shopify:inventory:write` | Read / adjust stock |
| `shopify:markets:read` | Read markets |
| `shopify:analytics:read` | Sales analytics |
| `shopify:discounts:read` / `shopify:discounts:write` | Read / change discount codes and automatic discounts |
| `shopify:metafields:read` / `shopify:metafields:write` | Read / change metafields |
| `shopify:shipping:read` / `shopify:shipping:write` | Read and preview / change the shipping rate rules and the carrier service |
| `shopify:admin:identity-map` | Diagnostics, staff mappings, disconnect, webhook repair |
| `shopify:admin:scope-seed` | Apply a reviewed scope-seed suggestion |
| `shopify:approve` | Decide Shopify approvals |
| `shopify:internal` | Used by the app itself |

## Link store records in a table

A dashboard table's link cell can point at a Shopify order, customer, product or return: the picker searches the store with your access ([Keep data in tables](../agents/dashboard-tables.md)).

## What agents can do

Read tools never wait. Every tool marked "Always" files an approval and changes nothing until a person approves it.

| Tool | What it does | Approval |
| --- | --- | --- |
| `home_load` | The Home dashboard | No |
| `orders_search`, `orders_get`, `orders_invoice_links` | Find and read orders and their invoices | No |
| `fulfillment_orders_get`, `fulfillments_get`, `refunds_get`, `returns_search`, `returns_get` | Read fulfillment, refund and return records | No |
| `abandoned_checkouts_list` | Abandoned checkouts with recovery links | No |
| `customers_search`, `customers_segment_search`, `customers_get`, `customers_get_by_external_id`, `repeat_rate` | Find customers, spend segments, repeat purchase rate | No |
| `draft_orders_list`, `draft_orders_get` | Read draft orders | No |
| `companies_search`, `companies_get` | Read B2B companies, their locations, contacts and catalogs | No |
| `products_search`, `products_get`, `products_publication_targets`, `variants_search`, `variants_get`, `variants_brief`, `variants_market_price` | Read products, their sales channels, variants and market prices | No |
| `inventory_levels_list`, `inventory_value`, `locations_list` | Stock per location and stock value | No |
| `stock_by_code` | Stock per product code: on hand, committed and available over every variant and location | No |
| `orders_noncanonical_lines`, `order_edit_swap_variant_preview` | Open orders selling a variant that is not their product's canonical one; what a swap would do | No |
| `markets_list`, `markets_get` | Read markets | No |
| `analytics_query` | Sales totals and store sessions over a period, by SKU, product or market, optionally per day, week or month | No |
| `discounts_search`, `discounts_get`, `metafields_list` | Read discount codes, automatic discounts and metafields | No |
| `order_note_set` | Set an order's internal staff note | No |
| `webhooks_repair` | Re-register the store webhooks | No |
| `order_update`, `order_cancel` | Change tags or note, cancel an order | Always |
| `order_edit_swap_variant` | Move a line's unshipped units onto the canonical variant at the same price | Always |
| `refunds_create` | Refund an order | Always |
| `draft_orders_create`, `draft_orders_update`, `draft_orders_delete`, `draft_orders_send`, `draft_orders_complete` | Draft orders (quotes) | Always |
| `fulfillments_create`, `fulfillments_cancel`, `fulfillments_update_tracking` | Fulfillments | Always |
| `products_create`, `products_update`, `products_delete`, `products_merge`, `products_publish`, `products_unpublish` | Products | Always |
| `variants_create`, `variants_update`, `variants_delete` | Variants | Always |
| `inventory_adjust`, `inventory_set_on_hand` | Change stock by a delta or to a count | Always |
| `discounts_create`, `discounts_bulk_create`, `discounts_update`, `discounts_delete` | Discount codes and automatic discounts | Always |
| `discounts_set_status` | Activate or deactivate a discount code or an automatic discount | Always |
| `returns_request`, `returns_approve`, `returns_decline`, `returns_refund`, `returns_close` | Returns | Always |
| `customers_update`, `customers_tag`, `customers_email_marketing_consent_update`, `customers_sms_marketing_consent_update` | Customers and consent | Always |
| `metafields_set`, `metafields_delete` | Metafields | Always |
| `shipping_rules_get`, `shipping_rates_preview`, `carrier_service_status` | Read the shipping rules, preview a cart's rates and why, see the carrier service | No |
| `shipping_rules_set`, `carrier_service_register` | Set the shipping rules, register the carrier service | Always |
| `connection_disconnect`, `staff_overrides_upsert`, `staff_overrides_delete`, `apply_seed_suggestion` | Admin actions | Always |

`discounts_search` lists discount codes and automatic discounts (the ones Shopify applies at checkout with no code); each result says which. `discounts_get` reads one in full: its value, the products and collections it applies to by name, and its minimum purchase. A discount's approval card names the products it applies to, its minimum purchase, and, for a change, the discount as it is before the change. `discounts_create` also creates an automatic discount (a percentage or amount off products or the whole order, a minimum purchase, the dates, and which other discounts it combines with), and `discounts_update` and `discounts_delete` change or remove one. An automatic discount's approval card shows its title, value, products, minimum purchase and what it combines with. A discount, code or automatic, can be limited to some of your Shopify markets: its approval card names the markets, and `discounts_search` and `discounts_get` say who a discount is available to. A minimum purchase amount is always in the store currency, also for a market that sells in another one.

When Shopify is still adding the codes of an approved `discounts_bulk_create`, the action finishes once they are all in, and the codes appear in its result then.

`order_cancel` takes Shopify's cancel reason: `CUSTOMER`, `DECLINED`, `FRAUD`, `INVENTORY`, `OTHER` (the default) or `STAFF`, in any case. Any other reason is refused before the request is staged. When Shopify refuses an approved action before running it (for example a value it does not accept), nothing changed: the request goes back to pending with Shopify's message, so you can fix it and approve again or decline it.

Calls to one store share a limit across every run of the app (four at a time), and a store that reports its query budget running low pauses the next calls until it has recovered.

`analytics_query` may return `partial: true` when the store's plan does not offer ShopifyQL. Treat that result as an estimate.

With `timeGrain` set to `day`, `week` or `month`, `analytics_query` returns one row per bucket, oldest first, each with a `date` field: the day, or the first day of the week or month, as YYYY-MM-DD. Grouped by SKU, each row also names the product. For example, `{metric: "sessions", groupBy: "none", timeGrain: "day", period: {since: "2026-05-01", until: "2026-05-31"}}` gives store sessions per day, and `{metric: "units", groupBy: "sku", timeGrain: "day", ...}` gives units sold per SKU per day. The `sessions` and `conversion_rate` metrics come from Shopify's sessions data, which has no product or market breakdown, so they take `groupBy: "none"` only.

`products_publish` with only a product publishes it on every sales channel it is not on yet, and `products_unpublish` takes it off the channels it is on. The approval card names each channel. Both need the store's sales channel permission: a connection approved before the app asked for it shows **Permissions update required**, and the tools refuse to stage a request until you click **Reconnect**.

`products_merge` moves the duplicate's variants and stock onto the product you keep, redirects the duplicate's storefront address to it, then deletes the duplicate. The redirect needs the store's navigation permission (`write_online_store_navigation`): without it the tool refuses before changing anything. A connection approved before the app asked for it shows **Permissions update required**: add the scope to the Shopify app's released scopes if your app lists them itself, then click **Reconnect**.

Related: [Invoicing](invoicing.md), [Shipping](shipping.md), [Approve what agents do](../agents/approvals.md), [Agent tools](../reference/agent-tools.md), [App settings](../reference/app-settings.md).
