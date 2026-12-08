// SPDX-License-Identifier: FSL-1.1-ALv2
//
// Static sandbox cases (`x-amzn-api-sandbox.static`) copied verbatim from the
// official SP-API models, github.com/amzn/selling-partner-api-models at commit
// d2f82d9afd02b18f3ba8ac9c4773b06a3475eb01. Each case is the request parameters the static sandbox matches and
// the answer it returns; the unit tests parse these, and src/live/sandbox-smoke.ts
// sends the same requests to the live static sandbox. (getListingsItem's case
// names no parameter: it matches any SKU.)

export interface SandboxCase {
  /** The model file and operation the case comes from. */
  source: string
  request: Record<string, unknown>
  response: unknown
}

// models/sellers-api-model/sellers.json, getMarketplaceParticipations, static case 0
export const SELLERS_PARTICIPATIONS: SandboxCase = {
  source: "models/sellers-api-model/sellers.json#getMarketplaceParticipations[0]",
  request: {},
  response: {
    payload: [
      {
        marketplace: {
          id: "ATVPDKIKX0DER",
          countryCode: "US",
          name: "Amazon.com",
          defaultCurrencyCode: "USD",
          defaultLanguageCode: "en_US",
          domainName: "www.amazon.com",
        },
        storeName: "BestSellerStore",
        participation: {
          isParticipating: true,
          hasSuspendedListings: false,
        },
      },
    ],
  },
}

// models/orders-api-model/orders_2026-01-01.json, searchOrders, static case 0
export const ORDERS_SEARCH_JP: SandboxCase = {
  source: "models/orders-api-model/orders_2026-01-01.json#searchOrders[0]",
  request: {
    createdAfter: "2024-12-25T00:00:00Z",
    marketplaceIds: ["A1VC38T7YXB528"],
    includedData: [
      "BUYER",
      "RECIPIENT",
      "PROCEEDS",
      "EXPENSE",
      "PROMOTION",
      "CANCELLATION",
      "FULFILLMENT",
      "PACKAGES",
    ],
  },
  response: {
    orders: [
      {
        orderId: "250-1234567-8901234",
        orderAliases: [
          {
            aliasId: "JP-ORDER-2024-001",
            aliasType: "SELLER_ORDER_ID",
          },
        ],
        createdTime: "2024-12-25T02:30:00Z",
        lastUpdatedTime: "2024-12-25T06:45:00Z",
        programs: ["PRIME"],
        associatedOrders: [],
        salesChannel: {
          channelName: "AMAZON",
          marketplaceId: "A1VC38T7YXB528",
          marketplaceName: "Amazon.co.jp",
        },
        buyer: {
          buyerName: "John Smith",
          buyerEmail: "buyer-email@marketplace.amazon.co.jp",
        },
        recipient: {
          deliveryAddress: {
            name: "John Smith",
            addressLine1: "123 Business Park",
            addressLine2: "Suite 456",
            city: "Tokyo",
            postalCode: "150-0002",
            countryCode: "JP",
            addressType: "RESIDENTIAL",
          },
        },
        proceeds: {
          grandTotal: {
            amount: "19940",
            currencyCode: "JPY",
          },
        },
        fulfillment: {
          fulfillmentStatus: "SHIPPED",
          fulfilledBy: "AMAZON",
          fulfillmentServiceLevel: "STANDARD",
          shipByWindow: {
            earliestDateTime: "2024-12-25T00:00:00Z",
            latestDateTime: "2024-12-25T23:59:59Z",
          },
        },
        orderItems: [
          {
            orderItemId: "25012345678901",
            quantityOrdered: 1,
            programs: ["TRANSPARENCY"],
            product: {
              asin: "B08C1W5N87",
              title: "Echo Dot (第4世代) スマートスピーカー with Alexa チャコール",
              sellerSku: "ECHO-DOT-4-JP-CHARCOAL",
              condition: {
                conditionType: "NEW",
                conditionSubtype: "NEW",
                conditionNote: "",
              },
              price: {
                unitPrice: {
                  amount: "5980",
                  currencyCode: "JPY",
                },
              },
              serialNumbers: ["ED4JP-2024-ABC123456789"],
            },
            proceeds: {
              proceedsTotal: {
                amount: "5980",
                currencyCode: "JPY",
              },
              breakdowns: [
                {
                  type: "ITEM",
                  subtotal: {
                    amount: "5980",
                    currencyCode: "JPY",
                  },
                },
              ],
            },
            expense: {
              pointsCost: {
                pointsGranted: {
                  pointsNumber: 60,
                  pointsMonetaryValue: {
                    amount: "60",
                    currencyCode: "JPY",
                  },
                },
              },
            },
            promotion: {
              breakdowns: [
                {
                  promotionId: "JP-WINTER-SALE-2024",
                },
              ],
            },
            fulfillment: {
              quantityFulfilled: 1,
              quantityUnfulfilled: 0,
            },
          },
          {
            orderItemId: "25012345678902",
            quantityOrdered: 2,
            product: {
              asin: "B07PFFMP9P",
              title: "Fire TV Stick 4K Max ストリーミングデバイス",
              sellerSku: "FIRE-TV-4K-MAX-JP",
              condition: {
                conditionType: "NEW",
                conditionSubtype: "NEW",
                conditionNote: "",
              },
              price: {
                unitPrice: {
                  amount: "6980",
                  currencyCode: "JPY",
                },
              },
              serialNumbers: ["FTV4KMAXJP-2024-GHI123456789", "FTV4KMAXJP-2024-JKL987654321"],
            },
            proceeds: {
              proceedsTotal: {
                amount: "13960",
                currencyCode: "JPY",
              },
              breakdowns: [
                {
                  type: "ITEM",
                  subtotal: {
                    amount: "13960",
                    currencyCode: "JPY",
                  },
                },
              ],
            },
            expense: {
              pointsCost: {
                pointsGranted: {
                  pointsNumber: 140,
                  pointsMonetaryValue: {
                    amount: "140",
                    currencyCode: "JPY",
                  },
                },
              },
            },
            fulfillment: {
              quantityFulfilled: 2,
              quantityUnfulfilled: 0,
            },
          },
        ],
      },
    ],
    pagination: {
      nextToken: "2YgYW55IGNhcm5hbCBwbGVhc3VyZS4",
    },
    createdBefore: "2024-12-25T03:00:00Z",
  },
}

// models/orders-api-model/orders_2026-01-01.json, searchOrders, static case 2
export const ORDERS_SEARCH_TAX: SandboxCase = {
  source: "models/orders-api-model/orders_2026-01-01.json#searchOrders[2]",
  request: {
    createdAfter: "2024-12-20T00:00:00Z",
    marketplaceIds: ["A2Q3Y263D00KWC"],
    includedData: ["BUYER", "RECIPIENT", "PROCEEDS", "FULFILLMENT", "TAX", "PAYMENT"],
  },
  response: {
    orders: [
      {
        orderId: "171-2345678-9012345",
        orderAliases: [
          {
            aliasId: "BR-BIZ-ORDER-2024-001",
            aliasType: "SELLER_ORDER_ID",
          },
        ],
        createdTime: "2024-12-22T15:30:00Z",
        lastUpdatedTime: "2024-12-23T10:00:00Z",
        programs: ["AMAZON_BUSINESS", "DELIVERY_BY_AMAZON"],
        salesChannel: {
          channelName: "AMAZON",
          marketplaceId: "A2Q3Y263D00KWC",
          marketplaceName: "Amazon.com.br",
        },
        buyer: {
          buyerName: "Carlos Oliveira",
          buyerEmail: "buyer-email@marketplace.amazon.com.br",
          buyerCompanyName: "Oliveira Tecnologia Ltda",
          buyerPurchaseOrderNumber: "PO-BR-2024-5678",
        },
        recipient: {
          deliveryAddress: {
            name: "Carlos Oliveira",
            companyName: "Oliveira Tecnologia Ltda",
            addressLine1: "Avenida Paulista, 1000",
            addressLine2: "Sala 301",
            city: "São Paulo",
            stateOrRegion: "SP",
            postalCode: "01310-100",
            countryCode: "BR",
            phone: "+55 11 91234-5678",
            extendedFields: {
              streetName: "Avenida Paulista",
              streetNumber: "1000",
              complement: "Sala 301",
              neighborhood: "Bela Vista",
            },
            addressType: "COMMERCIAL",
          },
        },
        proceeds: {
          grandTotal: {
            amount: "1599.90",
            currencyCode: "BRL",
          },
        },
        tax: {
          taxRegistrations: [
            {
              entityType: "BUYER",
              legalName: "Oliveira Tecnologia Ltda",
              taxRegistrationType: "VAT",
              taxRegistrationNumber: "1234567890",
            },
            {
              entityType: "MARKETPLACE",
              taxRegistrationType: "CNPJ",
              taxRegistrationNumber: "15436940",
            },
            {
              entityType: "MERCHANT",
              legalName: "TechStore",
            },
          ],
          taxInvoicing: {
            invoiceStatus: "PROCESSING",
          },
        },
        payment: {
          paymentExecutions: [
            {
              paymentMethod: "CreditCard",
              paymentAmount: {
                amount: "1599.90",
                currencyCode: "BRL",
              },
              acquirerId: "01.027.058/0001-91",
              cardBrand: "Visa",
              authorizationCode: "123456",
            },
          ],
        },
        fulfillment: {
          fulfillmentStatus: "UNSHIPPED",
          fulfilledBy: "MERCHANT",
          fulfillmentServiceLevel: "STANDARD",
          shipByWindow: {
            earliestDateTime: "2024-12-23T00:00:00Z",
            latestDateTime: "2024-12-24T23:59:59Z",
          },
          deliverByWindow: {
            earliestDateTime: "2024-12-26T00:00:00Z",
            latestDateTime: "2024-12-30T23:59:59Z",
          },
          promiseCalculationInputs: {
            transitTime: {
              details: {
                carrier: "Correios",
                shippingService: "SEDEX",
              },
              dataSource: "THIRD_PARTY_INTEGRATOR",
            },
          },
        },
        orderItems: [
          {
            orderItemId: "17123456789012",
            quantityOrdered: 1,
            product: {
              asin: "B09B8V1LZ3",
              title: "Notebook Dell Inspiron 15 3000",
              sellerSku: "DELL-I15-BR-001",
              condition: {
                conditionType: "NEW",
                conditionSubtype: "NEW",
              },
              price: {
                unitPrice: {
                  amount: "1599.90",
                  currencyCode: "BRL",
                },
                priceDesignation: "BUSINESS_PRICE",
              },
            },
            proceeds: {
              proceedsTotal: {
                amount: "1599.90",
                currencyCode: "BRL",
              },
              breakdowns: [
                {
                  type: "ITEM",
                  subtotal: {
                    amount: "1599.90",
                    currencyCode: "BRL",
                  },
                },
              ],
            },
            fulfillment: {
              quantityFulfilled: 0,
              quantityUnfulfilled: 1,
            },
          },
        ],
      },
    ],
    createdBefore: "2024-12-22T16:00:00Z",
  },
}

// models/orders-api-model/orders_2026-01-01.json, getOrder, static case 2
export const ORDER_GET_FBM: SandboxCase = {
  source: "models/orders-api-model/orders_2026-01-01.json#getOrder[2]",
  request: {
    orderId: "114-9876543-1234567",
    includedData: ["RECIPIENT", "PROCEEDS", "FULFILLMENT"],
  },
  response: {
    order: {
      orderId: "114-9876543-1234567",
      createdTime: "2025-03-10T14:00:00Z",
      lastUpdatedTime: "2025-03-10T14:30:00Z",
      programs: ["IN_STORE_PICK_UP"],
      salesChannel: {
        channelName: "AMAZON",
        marketplaceId: "ATVPDKIKX0DER",
        marketplaceName: "Amazon.com",
      },
      recipient: {
        deliveryAddress: {
          name: "Test Store #1234",
          companyName: "Test Store",
          addressLine1: "100 Main Street",
          addressLine2: "Suite 200",
          addressLine3: "",
          city: "Seattle",
          districtOrCounty: "",
          stateOrRegion: "WA",
          municipality: "",
          postalCode: "98101",
          countryCode: "US",
          phone: "+1 206 555 0100",
          addressType: "COMMERCIAL",
        },
      },
      proceeds: {
        grandTotal: {
          amount: "49.99",
          currencyCode: "USD",
        },
      },
      fulfillment: {
        fulfillmentStatus: "UNSHIPPED",
        fulfilledBy: "MERCHANT",
        fulfillmentServiceLevel: "STANDARD",
      },
      orderItems: [
        {
          orderItemId: "11498765431234",
          quantityOrdered: 1,
          product: {
            asin: "B0BSHF7WHW",
            title: "All-new Echo Pop | Full sound compact smart speaker with Alexa",
            sellerSku: "ECHO-POP-US-BLK",
            condition: {
              conditionType: "NEW",
              conditionSubtype: "NEW",
              conditionNote: "",
            },
            price: {
              unitPrice: {
                amount: "39.99",
                currencyCode: "USD",
              },
            },
          },
          proceeds: {
            proceedsTotal: {
              amount: "49.99",
              currencyCode: "USD",
            },
            breakdowns: [
              {
                type: "ITEM",
                subtotal: {
                  amount: "39.99",
                  currencyCode: "USD",
                },
              },
              {
                type: "TAX",
                subtotal: {
                  amount: "10.00",
                  currencyCode: "USD",
                },
              },
            ],
          },
          fulfillment: {
            quantityFulfilled: 0,
            quantityUnfulfilled: 1,
          },
          associatedOrderItems: [
            {
              orderId: "333-1234567-7654321",
              orderItemId: "11498765435678",
              associationType: "VALUE_ADD_SERVICE",
            },
          ],
        },
      ],
    },
  },
}

// models/orders-api-model/orders_2026-01-01.json, getOrder, static case 0
export const ORDER_GET_FULL: SandboxCase = {
  source: "models/orders-api-model/orders_2026-01-01.json#getOrder[0]",
  request: {
    orderId: "171-9876543-2109876",
    includedData: [
      "BUYER",
      "RECIPIENT",
      "PROCEEDS",
      "EXPENSE",
      "PROMOTION",
      "CANCELLATION",
      "FULFILLMENT",
      "PACKAGES",
    ],
  },
  response: {
    order: {
      orderId: "171-9876543-2109876",
      orderAliases: [
        {
          aliasId: "BR-CONSUMER-ORDER-2024-003",
          aliasType: "SELLER_ORDER_ID",
        },
      ],
      createdTime: "2024-12-24T20:30:00Z",
      lastUpdatedTime: "2024-12-25T08:15:00Z",
      programs: ["PRIME"],
      salesChannel: {
        channelName: "AMAZON",
        marketplaceId: "A2Q3Y263D00KWC",
        marketplaceName: "Amazon.com.br",
      },
      buyer: {
        buyerName: "Maria Silva Santos",
        buyerEmail: "buyer-email@marketplace.amazon.com.br",
      },
      recipient: {
        deliveryAddress: {
          name: "Maria Silva Santos",
          addressLine1: "Rua das Flores, 123",
          addressLine2: "Apartamento 45",
          addressLine3: "",
          city: "São Paulo",
          districtOrCounty: "",
          stateOrRegion: "SP",
          municipality: "",
          postalCode: "01234-567",
          countryCode: "BR",
          phone: "+55 11 98765-4321",
          extendedFields: {
            streetName: "Rua das Flores",
            streetNumber: "123",
            complement: "Apartamento 45",
            neighborhood: "Vila Madalena",
          },
          addressType: "RESIDENTIAL",
        },
      },
      proceeds: {
        grandTotal: {
          amount: "299.90",
          currencyCode: "BRL",
        },
      },
      fulfillment: {
        fulfillmentStatus: "UNSHIPPED",
        fulfilledBy: "MERCHANT",
        fulfillmentServiceLevel: "STANDARD",
        shipByWindow: {
          earliestDateTime: "2024-12-26T00:00:00Z",
          latestDateTime: "2024-12-27T23:59:59Z",
        },
        deliverByWindow: {
          earliestDateTime: "2024-12-28T00:00:00Z",
          latestDateTime: "2024-12-31T23:59:59Z",
        },
        labelPrintingWindow: {
          earliestDateTime: "2024-12-26T17:00:00Z",
        },
      },
      orderItems: [
        {
          orderItemId: "17198765432109",
          quantityOrdered: 1,
          product: {
            asin: "B08N5WRWNW",
            title: "Echo Dot (4ª Geração) | Smart Speaker com Alexa | Cor Preta",
            sellerSku: "ECHO-DOT-4-BR-PRETO",
            condition: {
              conditionType: "NEW",
              conditionSubtype: "NEW",
              conditionNote: "",
            },
            price: {
              unitPrice: {
                amount: "299.90",
                currencyCode: "BRL",
              },
            },
          },
          proceeds: {
            proceedsTotal: {
              amount: "299.90",
              currencyCode: "BRL",
            },
            breakdowns: [
              {
                type: "ITEM",
                subtotal: {
                  amount: "299.90",
                  currencyCode: "BRL",
                },
              },
            ],
          },
          promotion: {
            breakdowns: [
              {
                promotionId: "BR-NATAL-2024",
              },
            ],
          },
          fulfillment: {
            quantityFulfilled: 0,
            quantityUnfulfilled: 1,
            packing: {
              giftOption: {
                giftMessage: "Feliz Natal! Espero que goste do seu novo alto-falante inteligente!",
                giftWrapLevel: "STANDARD",
              },
            },
          },
        },
      ],
    },
  },
}

// models/listings-items-api-model/listingsItems_2021-08-01.json, searchListingsItems, static case 0
export const LISTINGS_SEARCH: SandboxCase = {
  source: "models/listings-items-api-model/listingsItems_2021-08-01.json#searchListingsItems[0]",
  request: {
    identifiersType: "SKU",
    identifiers: ["GM-ZDPI-9B4E", "HW-ZDPI-9B4E", "TC-ZDPI-9B4E"],
    marketplaceIds: ["ATVPDKIKX0DER", "A2EUQ1WTGCTBG2"],
    includedData: ["summaries", "offers", "fulfillmentAvailability", "issues"],
    pageSize: 1,
  },
  response: {
    numberOfResults: 3,
    pagination: {
      nextToken: "xsdflkj324lkjsdlkj3423klkjsdfkljlk2j34klj2l3k4jlksdjl234",
      previousToken: "ilkjsdflkj234lkjds234234lkjl234lksjdflkj234234lkjsfsdflkj333d",
    },
    items: [
      {
        sku: "GM-ZDPI-9B4E",
        summaries: [
          {
            marketplaceId: "ATVPDKIKX0DER",
            asin: "B071VG5N9D",
            productType: "LUGGAGE",
            conditionType: "new_new",
            status: ["BUYABLE"],
            itemName: "Hardside Carry-On Spinner Suitcase Luggage",
            createdDate: "2021-02-01T00:00:00Z",
            lastUpdatedDate: "2021-03-01T00:00:00Z",
            mainImage: {
              link: "https://www.example.com/luggage.png",
              height: 500,
              width: 500,
            },
          },
          {
            marketplaceId: "A2EUQ1WTGCTBG2",
            asin: "B071VG5N9D",
            productType: "LUGGAGE",
            conditionType: "new_new",
            status: [],
            itemName: "Hardside Carry-On Spinner Suitcase Luggage",
            createdDate: "2021-02-02T01:00:00Z",
            lastUpdatedDate: "2021-03-05T00:00:00Z",
            mainImage: {
              link: "https://www.example.com/luggage.png",
              height: 500,
              width: 500,
            },
          },
        ],
        offers: [
          {
            marketplaceId: "ATVPDKIKX0DER",
            offerType: "B2C",
            price: {
              currencyCode: "USD",
              amount: "100.00",
            },
            replenishmentDiscount: {
              discountPercentage: 5,
            },
            quantityDiscountPlan: {
              discountType: "PERCENT",
              levels: [
                {
                  lowerBound: 5,
                  value: "5.0",
                },
                {
                  lowerBound: 10,
                  value: "10.0",
                },
                {
                  lowerBound: 25,
                  value: "15.0",
                },
              ],
            },
          },
          {
            marketplaceId: "A2EUQ1WTGCTBG2",
            offerType: "B2C",
            price: {
              currencyCode: "CAD",
              amount: "130.00",
            },
          },
        ],
        fulfillmentAvailability: [
          {
            fulfillmentChannelCode: "DEFAULT",
            quantity: 100,
          },
        ],
        issues: [
          {
            code: "90220",
            message: "'size' is required but not supplied.",
            severity: "ERROR",
            attributeNames: ["size"],
            categories: ["MISSING_ATTRIBUTE", "LISTING"],
            marketplaceIds: ["ATVPDKIKX0DER"],
          },
          {
            code: "18027",
            message:
              "We believe the main image has text, logo, graphic, or watermark that is not permitted for this product type. Submit a compliant image to lift the suppression. Also refer to Product image requirements.",
            severity: "ERROR",
            categories: ["INVALID_IMAGE", "LISTING"],
            enforcements: {
              actions: [
                {
                  action: "SEARCH_SUPPRESSED",
                },
              ],
              exemption: {
                status: "EXEMPT_UNTIL_EXPIRY_DATE",
                expiryDate: "2025-05-28T00:36:48.914Z",
              },
            },
            marketplaceIds: ["ATVPDKIKX0DER", "A2EUQ1WTGCTBG2"],
          },
          {
            code: "99300",
            message:
              "Product Detail Page Rules Violation (Inaccurate information on product detail page).",
            severity: "ERROR",
            categories: ["PRODUCT"],
            enforcements: {
              actions: [
                {
                  action: "ATTRIBUTE_SUPPRESSED",
                },
              ],
              exemption: {
                status: "EXEMPT",
              },
            },
            marketplaceIds: ["ATVPDKIKX0DER", "A2EUQ1WTGCTBG2"],
          },
          {
            code: "18155",
            message:
              "The 'minimum price' is greater than the selling price (excluding shipping) for the listing. Review and update your price and/or minimum price.",
            severity: "ERROR",
            categories: ["INVALID_PRICE", "LISTING"],
            enforcements: {
              actions: [
                {
                  action: "LISTING_SUPPRESSED",
                },
              ],
              exemption: {
                status: "NOT_EXEMPT",
              },
            },
            marketplaceIds: ["ATVPDKIKX0DER"],
          },
          {
            code: "18742",
            message: "Restricted Products Policy Violation",
            severity: "ERROR",
            categories: ["PRODUCT"],
            enforcements: {
              actions: [
                {
                  action: "CATALOG_ITEM_REMOVED",
                },
              ],
              exemption: {
                status: "NOT_EXEMPT",
              },
            },
            marketplaceIds: ["ATVPDKIKX0DER"],
          },
        ],
      },
    ],
  },
}

// models/listings-items-api-model/listingsItems_2021-08-01.json, getListingsItem, static case 0
export const LISTING_GET: SandboxCase = {
  source: "models/listings-items-api-model/listingsItems_2021-08-01.json#getListingsItem[0]",
  request: {},
  response: {
    sku: "GM-ZDPI-9B4E",
    summaries: [
      {
        marketplaceId: "ATVPDKIKX0DER",
        asin: "B071VG5N9D",
        productType: "LUGGAGE",
        conditionType: "new_new",
        status: ["BUYABLE"],
        itemName: "Hardside Carry-On Spinner Suitcase Luggage",
        createdDate: "2021-02-01T00:00:00Z",
        lastUpdatedDate: "2021-03-01T00:00:00Z",
        mainImage: {
          link: "https://www.example.com/luggage.png",
          height: 500,
          width: 500,
        },
      },
      {
        marketplaceId: "A2EUQ1WTGCTBG2",
        asin: "B071VG5N9D",
        productType: "LUGGAGE",
        conditionType: "new_new",
        status: [],
        itemName: "Hardside Carry-On Spinner Suitcase Luggage",
        createdDate: "2021-02-02T01:00:00Z",
        lastUpdatedDate: "2021-03-05T00:00:00Z",
        mainImage: {
          link: "https://www.example.com/luggage.png",
          height: 500,
          width: 500,
        },
      },
    ],
    offers: [
      {
        marketplaceId: "ATVPDKIKX0DER",
        offerType: "B2C",
        price: {
          currencyCode: "USD",
          amount: "100.00",
        },
        audience: {
          value: "ALL",
          displayName: "Sell on Amazon",
        },
        replenishmentDiscount: {
          discountPercentage: 5,
        },
        quantityDiscountPlan: {
          discountType: "PERCENT",
          levels: [
            {
              lowerBound: 5,
              value: "5.0",
            },
            {
              lowerBound: 10,
              value: "10.0",
            },
            {
              lowerBound: 25,
              value: "15.0",
            },
          ],
        },
      },
      {
        marketplaceId: "A2EUQ1WTGCTBG2",
        offerType: "B2C",
        price: {
          currencyCode: "CAD",
          amount: "130.00",
        },
        audience: {
          value: "ALL",
          displayName: "Sell on Amazon",
        },
      },
    ],
    fulfillmentAvailability: [
      {
        fulfillmentChannelCode: "DEFAULT",
        quantity: 100,
      },
    ],
    issues: [
      {
        code: "90220",
        message: "'size' is required but not supplied.",
        severity: "ERROR",
        attributeNames: ["size"],
        categories: ["MISSING_ATTRIBUTE", "LISTING"],
        marketplaceIds: ["ATVPDKIKX0DER"],
      },
      {
        code: "18027",
        message:
          "We believe the main image has text, logo, graphic, or watermark that is not permitted for this product type. Submit a compliant image to lift the suppression. Also refer to Product image requirements.",
        severity: "ERROR",
        categories: ["INVALID_IMAGE", "LISTING"],
        enforcements: {
          actions: [
            {
              action: "SEARCH_SUPPRESSED",
            },
          ],
          exemption: {
            status: "EXEMPT_UNTIL_EXPIRY_DATE",
            expiryDate: "2025-05-28T00:36:48.914Z",
          },
        },
        marketplaceIds: ["ATVPDKIKX0DER", "A2EUQ1WTGCTBG2"],
      },
      {
        code: "99300",
        message:
          "Product Detail Page Rules Violation (Inaccurate information on product detail page).",
        severity: "ERROR",
        categories: ["PRODUCT"],
        enforcements: {
          actions: [
            {
              action: "ATTRIBUTE_SUPPRESSED",
            },
          ],
          exemption: {
            status: "EXEMPT",
          },
        },
        marketplaceIds: ["ATVPDKIKX0DER", "A2EUQ1WTGCTBG2"],
      },
      {
        code: "18155",
        message:
          "The 'minimum price' is greater than the selling price (excluding shipping) for the listing. Review and update your price and/or minimum price.",
        severity: "ERROR",
        categories: ["INVALID_PRICE", "LISTING"],
        enforcements: {
          actions: [
            {
              action: "LISTING_SUPPRESSED",
            },
          ],
          exemption: {
            status: "NOT_EXEMPT",
          },
        },
        marketplaceIds: ["ATVPDKIKX0DER"],
      },
      {
        code: "18742",
        message: "Restricted Products Policy Violation",
        severity: "ERROR",
        categories: ["PRODUCT"],
        enforcements: {
          actions: [
            {
              action: "CATALOG_ITEM_REMOVED",
            },
          ],
          exemption: {
            status: "NOT_EXEMPT",
          },
        },
        marketplaceIds: ["ATVPDKIKX0DER"],
      },
    ],
  },
}

// models/finances-api-model/finances_2024-06-19.json, listTransactions, static case 0
export const FINANCES_TRANSACTIONS: SandboxCase = {
  source: "models/finances-api-model/finances_2024-06-19.json#listTransactions[0]",
  request: {
    postedAfter: "2023-03-07",
    nextToken: "jehgri34yo7jr9e8f984tr9i4o",
  },
  response: {
    payload: {
      nextToken: "Next token value",
      transactions: [
        {
          sellingPartnerMetadata: {
            sellingPartnerId: "A3TH9S8BH6GOGM",
            accountType: "PAYABLE",
            marketplaceId: "ATIV93840DER",
          },
          relatedIdentifiers: [
            {
              relatedIdentifierName: "FINANCIAL_EVENT_GROUP_ID",
              relatedIdentifierValue: "4MVaHcsAfaYAlwlaPWrXJxrfUiKfYZ2ooWtY7528FUA",
            },
            {
              relatedIdentifierName: "ORDER_ID",
              relatedIdentifierValue: "8129762527551",
            },
          ],
          transactionType: "Shipment",
          postedDate: "2020-07-14T03:35:13.214Z",
          totalAmount: {
            currencyAmount: 10,
            currencyCode: "USD",
          },
        },
      ],
    },
  },
}
