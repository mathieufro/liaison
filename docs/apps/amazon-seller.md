---
title: Amazon Seller
description: "Connect an Amazon seller account read-only so agents can read orders, listings, stock and finance transactions through the Selling Partner API."
---

Amazon Seller gives your agents read-only access to one Amazon seller account through Amazon's Selling Partner API: the marketplaces you sell in, your orders, your listings with their prices, merchant-fulfilled stock and issues, and your finance transactions. Nothing is ever written to Amazon: it cannot ship an order, change a price or a stock level, or answer a buyer.

Orders come without personal data: no buyer name, address, email or phone.

## Connect your seller account

Amazon Seller connects through a private app you register and authorize yourself in Seller Central. Only the Primary User of the seller account can do it, and the account needs a Professional selling plan.

1. In Seller Central, open **Apps and Services › Develop Apps** and register as a private developer. Amazon reviews the form; answer its questions within 5 days.
2. Add an app client of type **SP API** with the roles Liaison reads with: Inventory and Order Tracking, Product Listing, Finance and Accounting. No restricted role is needed.
3. Open the app's **LWA credentials** and copy the client id and client secret.
4. Choose **Authorize app** next to the app and copy the refresh token. Each click makes a new token; older ones stay valid.
5. Copy your **Merchant Token** from **Settings › Account Info › Business Information**.
6. In Liaison, open **Settings › Connectors**, open the Amazon Seller card and click **Connect**. You need `amazon-seller:accounts:admin`.
7. Paste the client id, client secret, refresh token and merchant token, set **Region** (`eu` for Europe, `na` for the Americas, `fe` for Japan, Australia and Singapore) and the **Marketplace ids** you sell in, comma-separated (amazon.fr is `A13V1IB3VIYZZH`). Leave **Environment** empty, or set `sandbox` to try Amazon's test sandbox first.

The secrets never reach the app's code: Liaison exchanges the refresh token for a short-lived access token itself and adds it to each Amazon request. The connection may reach only Amazon's token endpoint and its Selling Partner API hosts.

## Ask about your Amazon business

Ask your agent, for example:

- "Which Amazon orders are still unshipped?"
- "What is the stock and price of SKU GM-ZDPI-9B4E on amazon.fr?"
- "Which listings have errors that suppress them?"
- "What did Amazon pay and charge on order 405-1234567-1234567?"

| Tool | What it reads |
|---|---|
| `connection_status` | Region, environment and the marketplaces the account sells in |
| `orders_search` | Orders by creation or update window, status and channel (default: the last 7 days) |
| `orders_get` | One order: status, ship-by date, total, items |
| `listings_search` | Listings by SKU, status or issue severity: ASIN, status, prices, merchant-fulfilled stock, issues |
| `listings_get` | One listing by SKU |
| `finances_transactions` | Shipments, refunds and fees posted (default: the last 30 days), or every transaction of one order |

Amazon throttles order searches hard (about one per 3 minutes), so the agent asks once for a whole window and pages through the results. A throttled call is retried a few times, then reported so you can try again later.

## Who can read what

| Role | Scopes | Reads |
|---|---|---|
| Member | `amazon-seller:accounts:read`, `amazon-seller:orders:read`, `amazon-seller:listings:read` | Connection status, orders, listings |
| Finance | Member's, plus `amazon-seller:finances:read` | Also finance transactions |
| Admin | Finance's, plus `amazon-seller:accounts:admin` | Also manages the connection |

`amazon-seller:approve` decides any Amazon Seller approvals; the app's tools only read, so none asks for one. See the [scope reference](../reference/scopes.md) and [roles](../admin/roles.md).
