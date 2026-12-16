---
title: Ship orders with Boxtal or DHL Express
description: "Connect Boxtal or your own DHL Express account, prepare and ship Shopify orders from the To prepare queue, print labels, follow returns and see which agent tools wait for approval."
---

The Shipping app ships parcels through two sellers: the Boxtal carrier network, and DHL Express on your own DHL account. It handles carrier quotes, shipments and prepaid return labels, tracking, and customs documents, with either seller or both. This page shows how to connect them, work the order queue, and what agents can do.

Until version 0.30.0 the app's id was `boxtal`. Upgrading renames it to `shipping` in place, with its data, settings and connections. Old links and routes that name `boxtal` open the Shipping app, Boxtal's webhooks keep their callback address, and an outside caller can still call a tool by its old `boxtal__` name for 60 days after the upgrade.

## Connect Boxtal

Boxtal has two API generations and the app needs a key pair for each.

1. Create a free account at boxtal.com: a test account for the sandbox, a normal account for live shipping.
2. In your Boxtal account's API / developer area, generate the v3 access key and secret, then the legacy v1 (EnvoiMoinsCher) key and secret.
3. In Liaison, open **Settings › Shipping › Carriers** and click **Connect** next to Boxtal.
4. Fill in **v1 API key**, **v1 API secret**, **v3 API key**, **v3 API secret**, and **Environment (sandbox|production)** (`sandbox` or `production`).

The four keys stay with the server: Liaison adds them to each Boxtal request itself, so the app's code never reads them. Only **Environment** is readable by the app, to pick the sandbox or production API.

Labels are fetched from Boxtal's document host, `document.boxtal.com` in production and `document.boxtal.build` in the sandbox. Both are among the outbound domains an admin approves when installing or upgrading the app.

Connecting needs `shipping:admin:connection`. Connect a shared company account as an organization connection, or other people and agents get `not_connected`. See [Connect apps](../connecting-apps.md).

Boxtal posts tracking and document events back to Liaison through two webhooks, signed with a secret Liaison generates (`boxtalWebhookSecret`). If tracking stops updating, an agent can re-register them with `webhooks_repair`. Each event is applied once: a repeat of an event already applied is acknowledged and ignored, and an event whose processing was interrupted is answered as not done yet, so it is delivered again and applied on a later attempt.

The API keys never reach the app's code: Liaison adds them to each Boxtal request itself.

## Connect DHL Express

DHL Express labels are bought on your own DHL Express account through the MyDHL API, next to Boxtal or on their own.

1. On the DHL developer portal, create an app with access to the MyDHL API and copy its API key and secret.
2. In Liaison, open **Settings › Shipping › Carriers** and click **Connect** next to DHL Express.
3. Fill in **API key**, **API secret**, **DHL Express account number** and **Environment (test|production)** (`test` or `production`).

Saving checks the key, the secret and the account number with a DHL rate request from the ship-from address before anything is stored. When DHL refuses them the form stays open with the reason ("DHL refused these credentials. Check the API key and secret." or "DHL refused this account number."), and an environment other than `test` or `production`, or an account number that is not 1 to 12 digits, is refused naming that field. When DHL does not answer, or today's DHL allowance is used, nothing is stored either: try again later. Without a ship-from address the key is stored unchecked, and the first quote checks it. Requests go only to `express.api.dhl.com`. The key and secret stay with the server, like Boxtal's; the account number and the environment are readable by the app.

Once connected, the **Carriers** section shows the DHL Express account below its **Connect** row:

- a **Test** or **Production** badge, and the account's last digits ("Account ending 6789"; a short number is never shown whole);
- whether the key was checked when saved, or **Not checked yet** until a ship-from address is set, or **Needs attention** with DHL's reason;
- the day's DHL API use ("120 of 500 DHL API calls today"), and while today's allowance is used, until when DHL rates are paused (they resume at 00:00 UTC);
- **Enabled for quotes**, shown only while Boxtal is connected too: off, quotes come from Boxtal only and DHL shipments already bought stay tracked;
- before you disconnect, how many DHL shipments are still in transit: disconnecting pauses their tracking and deletes nothing.

With both connected, quotes list Boxtal and DHL Express offers together, and the seller that priced an offer buys it (see [Choose between sellers](#choose-between-sellers)). With only DHL Express connected, the app works without Boxtal.

DHL Express sends no tracking events: the app asks DHL for the latest checkpoint of each shipment in transit every two hours. Disconnecting DHL Express calls nothing at DHL; its shipments stay listed and stop updating.

Cancelling a DHL Express label does not call DHL (an unused DHL label is not billed): the shipment is marked cancelled in Liaison, and when it was the last parcel booked for that day's courier collection, the collection is cancelled at DHL. Once DHL holds the parcel (any tracking event after the label was created, such as a pickup, a failed delivery attempt or an exception), it cannot be cancelled here: contact DHL. A shipment whose label purchase was interrupted has no DHL label number yet and cannot be cancelled either: check MyDHL+, then settle it (adopt the label number DHL shows, or release it when none was bought).

A return label from outside the ship-from country needs DHL Import Express on your account: ask DHL to enable it, then tick **Import Express is enabled on our DHL account** under **DHL Express options** (`dhl_import_express_enabled`). Until then such a return is refused before anything is bought. A return never books a courier collection. A return from a country with no DHL time-zone rule in the app (the United States, for example) is planned for the next business day at 12:00 UTC.

## Choose between sellers

With Boxtal and DHL Express both connected, a row's offer list (the **Carrier and offer** cell of the worklist, and a draft's offers) is one list, cheapest first, with each offer's carrier, price, delivery estimate and seller: **via Boxtal** or **DHL Express direct**. With one seller connected the list looks as before, with no seller tag. Pick an offer with the mouse or the keyboard; **Ship** buys exactly the offer the cell shows, from its seller. If the choice moved to the other seller after the purchase was sent for approval, approving buys nothing and says so (`offer_selection_changed`).

When a seller gave no offer, the list ends with **Sellers with no offer** and the reason: today's DHL API allowance is used, the seller refused the address or the account, did not answer, or has no price for this shipment. An offer whose seller has since been disconnected, or turned off for quotes, says so on the row and cannot be shipped until you pick another.

While DHL Express direct is connected, Boxtal's own DHL Express offers are hidden, so the list shows DHL once, on your account. Tick **Show DHL Express offers sold by Boxtal** under **DHL Express options** to list both (changing it needs `shipping:catalog:write`).

## DHL Express options

**Settings › Shipping › Carriers** has a **DHL Express options** block while DHL Express is connected. It needs `shipping:admin:connection`; anyone else sees "An admin manages the DHL Express options." Each part has its own **Save**.

| Part | What it sets |
| --- | --- |
| **Duties and taxes** | The countries where you pay duties and taxes (DDP). Everywhere else the recipient pays on delivery (DAP). DDP needs DHL to bill duties and taxes to your DHL account: ask your DHL account manager. |
| **Insurance** | Off by default. **Insure shipments worth at least** an amount in one currency: a shipment declared at or above it, in that currency, is insured. Each draft can still change it for its own shipment. |
| **Pickup** | By default a DHL pickup is booked with the first label of the day, with a closing time and where the driver collects. Tick **We have a regular daily DHL pickup** to book none. |
| **Customs identity** | The **Shipper EORI number** printed on your export customs documents (**Use it** fills it from your invoicing profile), and simplified duty and tax numbers (SDT, such as a UK VAT or an IOSS number) per destination country. |
| **Returns** | **Import Express is enabled on our DHL account**: return labels can then be bought from DHL Express. |
| **Carriers in quotes** | **Show DHL Express offers sold by Boxtal** (see above). |

The label's approval card shows the seller, the incoterm (DAP or DDP, with "Duties billed to your DHL account" for DDP) and the insured value, the same terms the label is bought with. Agents read and change these settings with `settings_dhl_get` and `settings_dhl_set`; they never invent an EORI or SDT number and ask for it instead.

## Set the ship-from address and label format

Open **Settings › Shipping**. Editing these sections needs `shipping:catalog:write`.

| Section | Fields |
| --- | --- |
| **Ship-from address** | **Company or name**, **Phone (E.164)**, **Email**, **Street**, **Postal code**, **City**, **Country (ISO code, e.g. FR)** |
| **Pickup points** | **Exclude relay and pickup point services** |
| **Labels** | **Label format** (for example `PDF_10x15` for a 10x15 cm thermal printer) |

The settings keys behind these fields are `street`, `postalCode` and `countryIsoCode` (the address, saved together by the sender-address tool) and `exclude_pickup_point_services` (a toggle, on by default). When it is on, quotes and shipments skip relay and access point delivery so a home delivery order is never quoted at a relay price. Turn it off to allow relay offers.

A new label format applies to shipments created after the change.

## Prepare and ship orders

Orders are prepared and shipped from one page, the **Shipping worklist**: the **Shipping** icon opens it, and so does **Shipping worklist** in the sidebar (the shipped history stays under **All shipments**). It is one table: every order still to prepare and every bought label, each row with its **State** (**To prepare**, **Label bought**, **Packed**, **Packed, fulfilled**, **Fulfilled, not packed**, **Fulfillment awaiting approval**, **Fulfillment failed**). The orders to prepare come first, then the bought labels, oldest request first. Its filters at the top are **All**, **To prepare**, **Ready to ship**, **To pack** and **Packed**, each with its count, and they filter that one table. The search, **All countries** and product filters and the column sorts apply to it too (a bought label has no order tags, so a tag filter hides the bought labels; **Country** is the one sort the bought labels follow). The sidebar badge counts the orders still to prepare plus the labels ready to ship, tinted while some orders still need a label.

The worklist refreshes in the background (when you come back to it, once a minute, after a reconnection). Rows update in place: nothing blanks and the page keeps its scroll.

**To prepare** has one row per open, unfulfilled Shopify order with physical goods. An order of digital goods only (software, a gift card) is not listed; an order with both is. A cancelled or refunded order is not listed either, except a partly refunded order that still has goods to ship: it stays until they ship. A row leaves the queue when Shopify reports the order fulfilled or when you exclude it.

1. Open **Shipping**, click **Shipping worklist** in the sidebar and pick **To prepare**.
2. Click **Pull orders** to fetch new orders and refresh quotes. **Refresh stale** re-quotes only the rows whose estimate is out of date.
3. On each row, set the status: **To prepare**, **Validated** or **On hold** (waiting on stock, a customer or a repair). An agent's call names the row by its `order_key` or its invoice's `document_ref`: one that names no row, order or document is refused and writes nothing, and so are two that name different rows.
4. Set the category, which decides the shipping document: **Sale** ships on the order's issued invoice. **Repair** and **Sample** ship on a proforma the app issues through [Invoicing](invoicing.md). That proforma may wait for approval, and the category is locked until it is decided. An order another sales channel took and the merchant ships (a marketplace order mirrored into the shop, see [Shopify](store.md)) has no invoice when that channel invoices its buyer: the next sync issues it a proforma at the price the buyer paid, worded "SOLD ON <CHANNEL> - INVOICED BY <CHANNEL>", and the row ships on it. An order the marketplace ships itself never reaches the worklist.
5. Pick the carrier offer if you do not want the cheapest one. Under the offer's price, **Paid** shows in blue what the customer paid for shipping on the Shopify order, in the order's currency, so you can compare the two. It stays when you pick another offer, and is left out when the order has no shipping line.
6. Click **Ship**. A label purchase waits for approval. Someone who can approve sees **Approve and buy** and **Decline** on the row.

The **Country** column shows the destination's two-letter code (hover it for the country's name). Click its header to sort by country, and use **All countries** to show one country only.

Click **x** on a row to exclude it from the worklist, tick **Show excluded** to see excluded rows, and **Restore** to put one back.

To ship something with no Shopify order (a repaired unit going back, a sample), click **Add shipment**.

### Which address a label goes to

A shipment takes its whole address (street, postal code, city, country) from one place, in this order:

1. The recipient typed on a shipment added with **Add shipment**.
2. The ship-to on the Shopify order.
3. A verified delivery address in the customer's contact (see [Contacts](../sales/contacts.md)), only when the order has no ship-to.
4. The address copied onto the customer's contact.
5. The customer's default address in Shopify.
6. The address printed on the invoice.

A phone, an email or a state can come from another of these only when that one is at the same address. Two addresses count as the same when the country, the postal code and the street match once case, accents, punctuation and short forms ("Str.", "Av.") are set aside. The house numbers must be the same.

When the order has a ship-to and the customer has a verified delivery address that is not the same place, the row shows **Address differs** and cannot ship until someone picks:

1. Click **Address differs** on the row. The order's address and the verified address open side by side under it.
2. Click **Use order address** or **Use verified address**.

The pick holds until either address changes; then the row shows **Address differs** again. An agent can ask for the same pick (`prep_set_address_choice`), which always waits for a person to approve it. Its approval card shows the two addresses as they read when it was asked. If either one changes before the approval, approving stores nothing, says so, and the row stays held: ask again. An agent is told at once when there is nothing to pick. For a return, which has no **To prepare** row, the pick is made the same way with `prep_set_address_choice` on the sale invoice.

### When Boxtal refuses the address

When Boxtal refuses a row's quote because of its address (a postal code that does not exist, a postal code and city that do not match, a missing state or province), the row shows **Quote failed:** with Boxtal's message. An agent can then propose a corrected address (`prep_propose_address_fix`), built from Boxtal's message and the order's own address lines only. It always waits for a person to approve it. Its approval card shows Boxtal's refusal, each changed field before and after, and the address the label would go to.

Approving writes the corrected fields to the row, not to the Shopify order or the contact, and quotes the row again. The correction can change the street, city, postal code and state, never the country. It holds while the fields it corrected still read the same; once the order's address is edited, the row ships to the order's address as it now reads. If the row's address changes between the proposal and the approval, approving stores nothing and says so. A row for an invoice with no Shopify order behind it works the same way: the shipment and its quote go to the corrected address.

Two addresses are the same place only when the country, postal code, city, street and house number all match (spelling, accents and common abbreviations aside). If the store cannot be reached when the label is bought, nothing is bought and the label is refused with "Could not read the order's address from the store; try again" rather than guessing an address.

Once the customer has a verified address, the label's approval card says which address the label goes to and whether it is verified, for example "Address: from the order, verified 2026-10-20 by Sam from a purchase order". A customer with no verified address ships as before: no **Address differs**, no extra line on the card.

## Print and pack

A bought label is a row of the worklist (filter **Ready to ship** to see only those), oldest request first. Its own actions are at the end of the row.

1. Click **Print pack** on a row. The label and the invoice print as two separate jobs. **Label** and **Invoice** open each one alone. An issued invoice whose PDF was never rendered is rendered then. A draft invoice is not printed: issue it in Invoicing first. If the render fails, open the invoice and use its retry action, then print again.
2. Select several rows and click **Print N packs** to get every label in one PDF and every invoice in another. A shipment of several parcels prints one label per parcel, all in its label PDF.
3. Tick the row as packed when the parcel is boxed. This fulfils the Shopify order with the tracking number and its carrier. Whether Shopify emails the customer is the Shopify app's **Shipping emails** setting (see [Shopify](store.md)). When the Shopify order has nothing left to fulfil (an after-sales or replacement parcel on an order that was fulfilled, closed or cancelled before), the row is ticked packed without a Shopify fulfillment and says so; the tracking number stays on the parcel.

The **Country** column, its **Country** sort and the **All countries** filter are the worklist's own, so they cover the bought labels too. **Select all** above the table selects the bought labels on screen.

**Tracking numbers.** Boxtal's own number is used when it gives one at purchase. A carrier that issues its number only at the first scan prints it on the label, so the app reads it there once the label exists: FedEx from the label text, UPS and DHL Express from the label text, or from the label image through the workspace's media analysis. A number read from a label is kept only when it has the carrier's format and check digit and the label shows the recipient's postcode. Ticking the row then fulfils the order with it; a number read from a label never fulfils an order by itself. When no number can be confirmed (media analysis off, no model key, no recipient postcode on file to check the read against, or the read did not pass the checks), the row says **Tracking to confirm** until the carrier's first scan brings the number. A read that fails for a passing reason (a timeout, a model or storage error) is tried again on the next pass, up to three times. On a FedEx label the number is the one printed in groups of four next to **TRK#**; other digit runs on the label (the recipient's phone, account numbers) are not taken for it. When ticking a row is refused with "No tracking number yet", or the row says **Tracking to confirm**, the row offers a field for the number printed on the label: **Pack with this number** checks it has the carrier's format and fulfils the order with it. A typed number never replaces one the row already has, and the carrier's own number replaces it at the first scan.

**Missing labels.** When a bought label still has no label document 15 minutes after purchase, the people who can ship (`shipping:shipments:write`) get one attention item naming the orders. It is updated as labels arrive and clears itself once they all have. Labels bought more than 3 days ago are left out.

You can also attach the label to a ticket reply from the row.

Unticking a fulfilled row asks first (**Untick this order?**): it cancels the Shopify fulfillment. On an invoice's **Shipment** tab, the **Label** document opens the label PDF; other documents are listed only.

### Print your own documents for a parcel

Each row also has **Print documents**: the organisation's document templates for shipments (a customs declaration, a certificate, a thank-you letter). Open it, tick the templates and click **Print**. A field the shipment does not hold prints as a grey blank for a person to fill.

The invoice, customer, address, carrier and lines come from the moment the label was bought, so a later change to the invoice does not change them. The tracking number is the row's current one, and stays blank until the carrier issues it. For FedEx it is labelled AWB. Labels bought before this existed print those fields as blanks.

When a document rule matches a parcel (by SKU, destination country or carrier), the row's **Paperwork** mark lists the templates it asks for, and **Print documents** opens with them ticked and marked **Needed**. Document rules are kept under the workspace's document templates. Rules for the record type `shipping:order` go further: their papers are generated on their own when the order enters **To prepare**, printed again with the tracking number after the label buy, and returned by **Print pack** with the invoice ([Generate shipping papers automatically](../admin/shipping-documents.md)).

## Follow shipments and returns

### A DHL Express shipment

A DHL Express shipment opens its own detail: the waybill number (AWB) with **Copy** and **Track on dhl.com**, the tracking events (**No DHL scan yet** before the first scan; DHL's scan times are shown in the place's local time and say so), when tracking was last checked and when it is checked next, the pieces, the incoterm, duties and insurance, and the pickup booked for the day (with DHL's reference) or why none was. The documents are the **Label**, the **Waybill** and the **Customs invoice (ours)**, with a line saying whether the invoice went to DHL electronically (Paperless Trade) or how many paper copies the print pack holds. **Re-fetch waybill** asks DHL once for a waybill the purchase did not bring back.

- **Void label** voids an unused label in Liaison (an agent's void waits for a person's approval; your own click voids at once). DHL has no cancel: destroy the printed label, and DHL bills per your contract for labels that were not used. There is no refund through Liaison.
- **Open claim** (on a shipment whose tracking shows an exception: lost, damaged or late) records the claim in Liaison. DHL Express claims are not sent to DHL: you file it with DHL Express customer service (MyDHL+ or your DHL contact), quoting the waybill, and keep the packaging and photos of the damage. The detail and the agent's result say so. A Boxtal shipment's claim is unchanged.

While today's DHL allowance is used, tracking is paused until 00:00 UTC and the detail says so; while DHL Express is disconnected, it says tracking is paused.

- **In transit**, **Delivered** and **All shipments** in the sidebar list shipments by state. A shipment's detail shows its tracking and documents; **Download** next to **Shipping label** opens the label upright, as the print pack does.
- **Returns** lists inbound return parcels (a DHL Express waybill imported by its number counts as a return when DHL says it was shipped from abroad to your ship-from country), with **Download return label** and the number of the document each return is linked to (**Document**). Return labels are created by an agent with `create_shipment` and `is_return: true`, which waits for approval.
- **Packages & products** (the **Catalog**) shows **Product shipping profiles**, **Packs (compound)** and **Local products**. **+ New pack** opens a form: the pack's name, gross weight, carton size and the products it holds (**+ Add a product**); **Create the pack** saves it, or says what is missing first. Agents edit them with `product_profile_upsert`, `pack_upsert`, `pack_delete` and `local_product_upsert`. Each edit saves in one piece: a pack with its whole list of components, a profile with the variants it links, so a failed save changes nothing.

### Share one shipping profile between variants

A shipping profile (unit weight, carton dimensions, short code, content category) can serve several product variants, for example the retail and the wholesale variant of the same item. Each variant links to at most one profile, so a weight or a code is changed once for all of them.

- **Product shipping profiles** in the **Catalog** lists each profile with its **Variants**, each named by its SKU (the store's variant id shows only when the variant has no SKU, and as a tooltip). A profile no variant uses shows **Unused** and a **Delete** button.
- **Variants without a shipping profile** lists the variants a prepared order found with no profile. **Link to existing profile** picks a profile for the variant.
- Linking does not recalculate orders already prepared: they keep their parcels until the next sync (**Pull orders**).
- Agents use `product_profile_link` and `product_profile_unlink` for one variant, `product_profile_merge` to fold duplicate profiles into one, and `product_profile_delete` for a profile no variant uses. A merge first shows which variants move and which fields differ; it is refused when fields differ unless the agent names the profile whose values win. A delete is refused while a variant still links to the profile.
- `product_profile_upsert` changes only the fields it is given. On a variant that shares its profile with others it is refused, naming those variants, unless the agent confirms the edit is for all of them.
- Moving a variant that already has a profile to another one is shown first: the fields that change, and the fact that the variant then goes into that profile's packs. It is applied only once confirmed.

### Short codes live on the product

A profile's short code is also saved on the SKU of every variant linked to it, in Liaison's product attributes, so other apps can show it (the Shopify **Orders** list sums up each cart with it). Changing a profile's code updates its SKUs at once. If that update waits for an approval or fails, the catalog row shows **Short code not synced yet**, drafts use the profile's new code meanwhile, and Boxtal retries every night. When two profiles linked to one SKU give it different codes, Boxtal writes neither and the row shows **Short code conflicts with another profile**. Every night Boxtal also fills in the codes the product attributes do not have yet and never overwrites one set elsewhere. When a draft is built, a variant's short code is read from the product attributes first; the profile's own code is used when the SKU has none or is not synced yet.

Profiles created before this existed are converted automatically, one profile per variant. Duplicates are not merged until you or an agent merges them.

### Settle an unfinished label purchase

A label purchase can be cut off after Boxtal took the order but before Liaison saved its id. Liaison records the purchase before it calls Boxtal, in a save of its own, so a cut-off purchase always leaves this row behind. After 15 minutes such a row shows in `stuck_list` as `create_orphan`, and the invoice cannot get another label while it is there. Liaison never buys, cancels or retries anything for it on its own.

Look the invoice up in the Boxtal dashboard, then settle the row with `settle_orphan_create`:

- **A label exists:** `outcome: "adopt"` with the Boxtal order id from the dashboard. Liaison reads that order back from Boxtal and links it to the row, which then tracks like any other shipment.
- **No label was bought:** `outcome: "release"`. The row is closed in Liaison only (it tells Boxtal nothing), leaves `stuck_list`, and the invoice can get a new label.

Release is refused when the row already holds a Boxtal order id. Both are refused on a row that is not an unfinished purchase. Anyone with `shipping:shipments:write` can settle a row; an agent's call waits for approval. An unsettled row is logged once, then once a day.

A shipment is refused, not silently created, when a product has no shipping profile (`no_profile`), a parcel has no weight (`missing_weight`), or an export line lacks an HS code, origin or customs value.

The order prep list and the label use the same rule for which invoice lines are parcels, so a row shows ready only when its label can be bought. A line with no product link that is a shipping charge ("Shipping", "Frais de port", "Versandkosten" and the like), a shipping or software line, or a line with no quantity packs nothing and never blocks. Any other line with no product link is a product whose link is missing: the row shows **Unresolved pack** and the label is refused until it is resolved or the carton is set by hand. On an export, the customs declaration lists the same lines: a shipping charge is not declared as goods, and every product line is. A partial shipment (some of an order's lines or quantities) declares only its own lines and quantities, and its approval card shows that declared value, not the whole invoice's. Its parcels and their weight are the batch's own as well: the card's package, the quote (`quote` with the same `lines`) and the label are priced and bought at the batch's weight. A package set by hand on the draft (`shipment_draft_set_package`) still wins over the computed one.

## Import existing shipments

The shipments list has an **Import** button for shipments bought outside Liaison. With DHL Express connected, pick the seller first: the box starts on DHL Express waybill numbers when DHL is the only seller, and someone who may not read the DHL connection still gets the choice.

- **Boxtal order ids**: only orders created through your Boxtal API application can be fetched; Boxtal has no API to list orders made in its web interface.
- **DHL Express waybill numbers**: Liaison imports each shipment's tracking and its waybill copy (two DHL calls per number). DHL does not serve a label again, so an imported DHL shipment has no label: print it from MyDHL+. A waybill already in Liaison is updated, never duplicated, and keeps its label, its void and its documents; one already in Liaison through Boxtal is left to Boxtal and reported as already there. A number DHL does not know is reported as not found.

Agents use `import_shipments` with `backend: "dhl_express"` for waybill numbers.

## Import products, packs and shipping profiles

An import (`POST /api/imports`, see [Settings](../admin/settings.md#undo-an-import)) can bring your shipping catalog from another tool. It needs `shipping:catalog:write`.

- **Local products** (`boxtal.local-product`): a SKU and a label. A SKU that already exists is skipped.
- **Packs** (`boxtal.pack`): a name, dimensions, gross weight and the products inside, each named by SKU or Shopify product id. Local products are imported first, so a pack can name one from the same file. A pack whose products cannot all be found is not imported.
- **Shipping profiles** (`boxtal.shipping-profile`): the unit weight and shipping details of one product, imported as a profile of its own linked to that product. A product that already has a profile is skipped.

An import never changes a row that is already there. The run can be undone under **Settings › Organization › Imports**.

## Scopes

| Scope | What it allows |
| --- | --- |
| `shipping:quotes:read` | Get carrier quotes |
| `shipping:shipments:read` | Read shipments, drafts, queues and tracking |
| `shipping:shipments:write` | Create, cancel and manage shipments and queue rows |
| `shipping:documents:read` | Fetch labels and customs documents |
| `shipping:catalog:read` | Read profiles, packs, products and shipping settings |
| `shipping:catalog:write` | Edit profiles, packs, products and shipping settings |
| `shipping:admin:connection` | Connect the Boxtal account |
| `shipping:approve` | Decide shipping approvals, such as label purchases |
| `shipping:internal` | Used by the app itself |

## Link shipments in a table

A dashboard table's link cell can point at a Boxtal shipment: the picker searches your shipments with your access ([Keep data in tables](../agents/dashboard-tables.md)).

## Short product codes

The products column and `to_ship_by_product` show each SKU under its short product code. The rules (house prefixes and channel suffixes to strip, aliases, display ranks) are the organisation's own, kept by Liaison and shared by every app and dashboard: `settings_product_codes_get` and `settings_product_codes_set` read and change them. Changing them needs `kernel:products:write` as well as `shipping:catalog:write`; a change an agent asks for waits for a person's approval.

Rules an older version of Boxtal kept on its own are moved there once, within a minute of the upgrade, and merged entry by entry: an alias, rank, prefix or suffix set since in the organisation's rules keeps its value, and every other old entry is added. Until then the settings read shows the merge, and a change made through the settings includes it. If the old rules cannot be moved (Liaison refuses them, or 30 tries fail), they are kept aside and the settings read says so in `migration_problem`; setting the rules replaces them.

## Count units to ship per product

`to_ship_by_product` adds up the To prepare queue by product: one row per short product code, with the units still to ship (`units`) and how many orders need it (`orders`), plus `total_units` and the time it read the queue (`as_of`). It uses your short product codes (`settings_product_codes_get`), the same codes as the products column, so a wholesale variant counts under its retail code. A partially shipped order counts only what it still has to ship, and excluded rows are left out. Rows follow your code ranks. It never calls Boxtal.

It works as a dashboard source. A table's lookup column reads it with the source `shipping:to_ship_by_product` and `rowsPath: "rows"`, matching the field `code` against a column of product codes and showing `units` ([Keep data in tables](../agents/dashboard-tables.md)). A code with nothing left to ship has no row, so its cell stays empty.

## What agents can do

Tools marked "Always" file an approval and nothing happens until a person approves it.

| Tool | What it does | Approval |
| --- | --- | --- |
| `quote`, `quote_batch` | Carrier quotes for one draft or route, or a whole batch of orders, from every connected seller; a seller that gave no offer is listed in `backend_errors` | No |
| `shipment_draft_create` | Start a shipment draft from an invoicing document | No |
| `shipment_draft_get` | Read a shipment draft | No |
| `shipment_draft_set_package`, `shipment_draft_set_customs` | Change a draft's cartons or a customs line | No |
| `create_shipment` | Buy the label for a draft from the seller that quoted the offer (`backend` with `offer_code` when both sellers are connected; `is_return: true` for a prepaid return) | Always |
| `cancel_shipment` | Cancel a shipment not yet dispatched (a DHL Express label is voided in Liaison, with no refund) | Always |
| `claim_open` | Open a carrier claim on a lost or damaged parcel (a DHL Express claim is recorded in Liaison and filed with DHL by a person) | Always |
| `settle_orphan_create` | Settle an unfinished label purchase: link the Boxtal order, or release it when no label was bought | Always |
| `track`, `get_shipment`, `get_documents` | Tracking, live status, labels and customs documents | No |
| `search`, `queue_counts`, `to_prepare_list`, `ready_list`, `returns_list`, `exceptions_list`, `stuck_list` | Find shipments and read the queues | No |
| `prep_list`, `prep_sync`, `prep_unlinked_list`, `prep_order_prefill`, `prep_document_pdf` | Read and refresh the To prepare queue | No |
| `to_ship_by_product` | Units still to ship per product code, read from the To prepare queue | No |
| `prep_set_status`, `prep_set_category`, `prep_select_offer` (with the offer's `backend` when both sellers are connected), `prep_set_note`, `prep_exclude`, `prep_restore`, `prep_add_shipment` | Work queue rows. A row given by `document_ref` must name an existing invoicing document (id or number), else the call is refused as `document_not_found` | No |
| `prep_set_address_choice` | Pick the order's address or the verified one when they differ | Always for an agent |
| `prep_propose_address_fix` | Propose a corrected address after Boxtal refused the quote for it | Always for an agent |
| `ready_set_packed` | Tick a parcel packed, which fulfils the Shopify order | No |
| `print_pack`, `print_pack_batch` | Prepare print documents (label, invoice and the order's generated papers) | No |
| `order_print_record_get` | Read an order as the record its paper templates fill | No |
| `print_record_get` | Read a shipment as the data its document templates fill | No |
| `import_shipments`, `import_label_document` | Import existing Boxtal orders and labels, or DHL Express shipments by waybill number | No |
| `attention_rules_list`, `attention_rule_upsert`, `attention_rule_delete` | Rules that flag shipments needing extra paperwork | No |
| `list_content_categories` | Boxtal customs content categories | No |
| `packages_list`, `product_profile_upsert`, `product_profile_link`, `product_profile_unlink`, `product_profile_merge`, `product_profile_delete`, `pack_upsert`, `pack_delete`, `local_product_upsert` | Read and edit the shipping catalog | No |
| `settings_sender_address_get` | Read the ship-from address | No |
| `settings_sender_address_set` | Set the ship-from address | Always |
| `settings_carrier_allowlist_get`, `settings_carrier_allowlist_set` | Carriers used in routine quoting | No |
| `settings_label_format_get`, `settings_label_format_set` | Default label format | No |
| `settings_dhl_get`, `settings_dhl_set` | DHL Express settings: pickup, DDP destinations, insurance, shipper EORI, SDT numbers (needs `shipping:admin:connection`) | No |
| `settings_product_codes_get` | Read the organisation's product code rules, the short codes in the To prepare grid | No |
| `settings_product_codes_set` | Change the organisation's product code rules (also needs `kernel:products:write`) | For an agent |
| `settings_packaging_policy_get`, `settings_packaging_policy_set` | How leftover items are boxed, nominal proforma value | No |
| `webhooks_repair` | Re-register the Boxtal webhooks | No |

`prep_sync` also copies an order's ship-to onto the recipient's contact, under its shipping address, when the contact has none (or lacks its state, phone or email). It never overwrites a filled field. This is the app's own write, so it runs without the approval an agent's contact edit waits for.

When Boxtal refuses a row's quote or returns no offer, the row has no estimate and says why, for example "Quote failed: no offers returned". The reason is Boxtal's own message, and a refused label says which field Boxtal refused. A destination with no postal codes (the United Arab Emirates, Qatar, Hong Kong and the like) needs none: the row is not held for one, and whatever an address parse took for one there is not sent. Names and addresses are sent in the characters Boxtal accepts: accents are transliterated ("Zoë" becomes "Zoe"), typographic quotes and dashes become plain ones, and characters with no Latin form are left out; a name written only in another script reads as missing. `prep_sync` lists the failed rows (how many, and the first three with their reason) in its result.

`settings_sender_form_get`, `settings_form_get` and `settings_form_set` back the settings page and are not offered to agents.

Related: [Invoicing](invoicing.md), [Store](store.md), [Approve what agents do](../agents/approvals.md), [Agent tools](../reference/agent-tools.md), [App settings](../reference/app-settings.md).
