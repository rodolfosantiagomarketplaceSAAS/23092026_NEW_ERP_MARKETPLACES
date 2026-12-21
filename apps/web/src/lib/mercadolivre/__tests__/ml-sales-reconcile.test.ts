import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPackShippingProration,
  computeLastUpdatedSyncWindows,
  evaluateMlClaimReturnOutcome,
  extractSaleFeeCampaignRebate,
  hasConfirmedPaymentRefund,
  reconcileOrderFinancials,
  resolveMlOrderStatus,
  type ExtractedOrderDraft,
} from "../financial-reconciliation";

test("venda real #2000016233183319 (Israel R$ 63,00): abate frete pago pelo comprador (+R$ 5,99) e neutraliza juros do comprador (R$ 7,87), resultando em R$ 47,29 de repasse e 12% comissão", () => {
  // Arrange — payload exato retornado pelo Mercado Pago / Mercado Livre na venda #2000019747930870
  const result = reconcileOrderFinancials({
    grossSaleAmount: 63,
    orderItemsSaleFeeTotal: 7.56,
    shipmentSellerCost: 8.15,
    shipmentBuyerCreditToSeller: 5.99,
    payments: [
      {
        id: 191375878550,
        status: "approved",
        transaction_amount: 63,
        transaction_details: {
          net_received_amount: 41.3,
          total_paid_amount: 70.87,
        },
        fee_details: [
          {
            amount: 7.87,
            fee_payer: "collector",
            type: "financing_fee",
          },
        ],
        charges_details: [
          {
            name: "financing_transfer",
            type: "fee",
            accounts: { from: "payer", to: "collector" },
            amounts: { original: 7.87, refunded: 0 },
          },
          {
            name: "financing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 7.87, refunded: 0 },
          },
          {
            name: "mp_processing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 1.73, refunded: 0 },
          },
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 5.83, refunded: 0 },
          },
          {
            name: "shp_cross_docking",
            type: "shipping",
            accounts: { from: "collector", to: "1745333938" },
            amounts: { original: 14.14, refunded: 0 },
          },
        ],
      },
    ],
  });

  // Assert
  assert.equal(result.mlCommissionAmount, 7.56);
  assert.equal(result.mlCommissionPct, 12);
  assert.equal(result.mlShippingCost, 8.15);
  assert.equal(result.mlPromoRebate, 0);
  assert.equal(result.mpNetReleased, 47.29);
});

test("juros de parcelamento do comprador maiores que a comissão (Augusto R$ 140,83) não inflam comissão nem geram falso estorno", () => {
  // Arrange
  const result = reconcileOrderFinancials({
    grossSaleAmount: 140.83,
    orderItemsSaleFeeTotal: 16.9,
    shipmentSellerCost: 18.15,
    shipmentBuyerCreditToSeller: 0,
    payments: [
      {
        id: 189976732073,
        status: "approved",
        transaction_amount: 140.83,
        transaction_details: {
          net_received_amount: 105.78,
          total_paid_amount: 158.59,
        },
        fee_details: [
          { amount: 17.76, fee_payer: "collector", type: "financing_fee" },
        ],
        charges_details: [
          {
            name: "financing_transfer",
            type: "fee",
            accounts: { from: "payer", to: "collector" },
            amounts: { original: 17.76, refunded: 0 },
          },
          {
            name: "financing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 17.76, refunded: 0 },
          },
          {
            name: "mp_processing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 3.87, refunded: 0 },
          },
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 13.03, refunded: 0 },
          },
          {
            name: "shp_cross_docking",
            type: "shipping",
            accounts: { from: "collector", to: "1745333938" },
            amounts: { original: 18.15, refunded: 0 },
          },
        ],
      },
    ],
  });

  // Assert
  assert.equal(result.mlCommissionAmount, 16.9);
  assert.equal(result.mlCommissionPct, 12);
  assert.equal(result.mlShippingCost, 18.15);
  assert.equal(result.mlPromoRebate, 0);
  assert.equal(result.mpNetReleased, 105.78);
});

test("carrinho multi-item (Pack #2000015487297721): rateia frete único de R$ 16,40 sem criar falso estorno no 2º item", () => {
  // Arrange
  const fin1 = reconcileOrderFinancials({
    grossSaleAmount: 55.95,
    orderItemsSaleFeeTotal: 6.71,
    shipmentSellerCost: 16.4,
    payments: [
      {
        id: 1,
        status: "approved",
        transaction_amount: 55.95,
        transaction_details: { net_received_amount: 32.84, total_paid_amount: 55.95 },
        charges_details: [
          {
            name: "mp_financing_1x_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 0.07, refunded: 0 },
          },
          {
            name: "mp_processing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 1.54, refunded: 0 },
          },
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 5.1, refunded: 0 },
          },
          {
            name: "shp_cross_docking",
            type: "shipping",
            accounts: { from: "collector", to: "1745333938" },
            amounts: { original: 16.4, refunded: 0 },
          },
        ],
      },
    ],
  });

  const fin2 = reconcileOrderFinancials({
    grossSaleAmount: 54.05,
    orderItemsSaleFeeTotal: 6.49,
    shipmentSellerCost: 16.4,
    payments: [
      {
        id: 2,
        status: "approved",
        transaction_amount: 54.05,
        transaction_details: { net_received_amount: 47.56, total_paid_amount: 54.05 },
        charges_details: [
          {
            name: "mp_financing_1x_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 0.06, refunded: 0 },
          },
          {
            name: "mp_processing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 1.49, refunded: 0 },
          },
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 4.94, refunded: 0 },
          },
        ],
      },
    ],
  });

  const makeDraft = (
    id: number,
    gross: number,
    fin: ReturnType<typeof reconcileOrderFinancials>
  ): ExtractedOrderDraft => ({
    ml_order_id: id,
    ml_pack_id: 2000015487297721,
    ml_shipment_id: 48239051008,
    ml_seller_id: "3398590895",
    store_name: "SANTFELICE",
    order_date: "2026-11-24T12:00:00Z",
    shipping_deadline: null,
    status: "paid",
    cancellation_reason: null,
    mlb_id: "MLB1",
    sku: null,
    product_title: "Item Pack",
    product_thumbnail: null,
    permalink: null,
    quantity: 1,
    buyer_name: "Comprador",
    buyer_document: null,
    is_business_buyer: false,
    gross_sale_amount: gross,
    ml_commission_pct: fin.mlCommissionPct,
    ml_commission_amount: fin.mlCommissionAmount,
    ml_shipping_cost: fin.mlShippingCost,
    ml_promo_rebate: fin.mlPromoRebate,
    mp_net_released: fin.mpNetReleased,
    mp_release_date: null,
    mp_release_status: "pending",
    shipment_fallback_seller_cost: 16.4,
    has_consolidated_pack_payment: false,
    used_shipment_cost_fallback: fin.usedShipmentCostFallback,
  });

  const drafts = [makeDraft(1, 55.95, fin1), makeDraft(2, 54.05, fin2)];

  // Act
  applyPackShippingProration(drafts);

  // Assert — soma exata: 40,90 + 39,50 = R$ 80,40 (32,84 + 47,56)
  assert.equal(drafts[0].ml_promo_rebate, 0);
  assert.equal(drafts[1].ml_promo_rebate, 0);
  assert.equal(drafts[0].ml_shipping_cost, 8.34);
  assert.equal(drafts[1].ml_shipping_cost, 8.06);
  assert.equal(drafts[0].mp_net_released, 40.9);
  assert.equal(drafts[1].mp_net_released, 39.5);
});

test("venda sem pack com frete do comprador embutido no mesmo pagamento (Ítalo R$ 74,95 + R$ 34,99 frete): não duplica crédito e mantém repasse exato R$ 53,01", () => {
  // Arrange — payment_id único (shipmentBuyerCreditToSeller = 0 pois já está em shipping_amount = 34.99)
  const result = reconcileOrderFinancials({
    grossSaleAmount: 74.95,
    orderItemsSaleFeeTotal: 8.99,
    shipmentSellerCost: 12.95,
    shipmentBuyerCreditToSeller: 0,
    payments: [
      {
        id: 184755952466,
        status: "approved",
        transaction_amount: 74.95,
        shipping_amount: 34.99,
        transaction_details: {
          net_received_amount: 53.01,
          total_paid_amount: 102.44,
        },
        charges_details: [
          {
            name: "shp_cross_docking",
            type: "shipping",
            accounts: { from: "collector", to: "1745333938" },
            amounts: { original: 47.94, refunded: 0 },
          },
          {
            name: "mp_processing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 0.07, refunded: 0 },
          },
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 8.92, refunded: 0 },
          },
        ],
      },
    ],
  });

  // Assert
  assert.equal(result.mlCommissionAmount, 8.99);
  assert.equal(result.mlShippingCost, 12.95);
  assert.equal(result.mlPromoRebate, 0);
  assert.equal(result.mpNetReleased, 53.01);
});

test("venda real #2000016375455089 (Loja RN R$ 62,01): frete CXDE diferido (R$ 8,15 fora de charges_details) e promoção 100% seller concilia repasse exato R$ 46,42", () => {
  // Arrange — payload real retornado pela API ML/MP para subpedido #2000019907303912
  const rebate = extractSaleFeeCampaignRebate({
    details: [
      {
        type: "discount",
        items: [{ id: "MLB5577879441", quantity: 1, amounts: { seller: 6.89, total: 6.89 } }],
        supplier: { funding_mode: "seller", offer_id: "OFFER-MLB5577879441-14436079560" },
      },
    ],
  });

  const result = reconcileOrderFinancials({
    grossSaleAmount: 62.01,
    orderItemsSaleFeeTotal: 7.44,
    shipmentSellerCost: 8.15,
    shipmentBuyerCreditToSeller: 0,
    saleFeeCampaignRebate: rebate,
    payments: [
      {
        id: 191503367007,
        status: "approved",
        transaction_amount: 62.01,
        shipping_amount: 0,
        transaction_details: {
          net_received_amount: 54.57,
          total_paid_amount: 62.01,
        },
        charges_details: [
          {
            name: "mp_processing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 0.06, refunded: 0 },
          },
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 7.38, refunded: 0 },
          },
        ],
      },
    ],
  });

  // Assert
  assert.equal(rebate, 0);
  assert.equal(result.mlCommissionAmount, 7.44);
  assert.equal(result.mlCommissionPct, 12);
  assert.equal(result.mlShippingCost, 8.15);
  assert.equal(result.mlPromoRebate, 0);
  assert.equal(result.mpNetReleased, 46.42);
  assert.equal(result.usedShipmentCostFallback, true);
});

test("venda real #2000016099518793 (Loja SANTFELICE R$ 48,74): recompõe comissão bruta R$ 5,85 (12%) + estorno campanha +R$ 0,66 (sale_fee) e desconta frete CXDE R$ 6,85 => repasse R$ 36,70", () => {
  // Arrange — payload real retornado pela API ML/MP para subpedido #2000019601515866
  const rebate = extractSaleFeeCampaignRebate({
    details: [
      {
        type: "discount",
        items: [{ id: "MLB7433095648", quantity: 1, amounts: { seller: 3.5, total: 4.16 } }],
        supplier: { funding_mode: "sale_fee", offer_id: "OFFER-MLB7433095648-14130846492" },
      },
    ],
  });

  const result = reconcileOrderFinancials({
    grossSaleAmount: 48.74,
    orderItemsSaleFeeTotal: 5.19,
    shipmentSellerCost: 6.85,
    shipmentBuyerCreditToSeller: 0,
    saleFeeCampaignRebate: rebate,
    payments: [
      {
        id: 188968740853,
        status: "approved",
        transaction_amount: 48.74,
        shipping_amount: 0,
        transaction_details: {
          net_received_amount: 43.55,
          total_paid_amount: 48.74,
        },
        charges_details: [
          {
            name: "mp_processing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 0.04, refunded: 0 },
          },
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 5.15, refunded: 0 },
          },
        ],
      },
    ],
  });

  // Assert
  assert.equal(rebate, 0.66);
  assert.equal(result.mlCommissionAmount, 5.85);
  assert.equal(result.mlCommissionPct, 12);
  assert.equal(result.mlShippingCost, 6.85);
  assert.equal(result.mlPromoRebate, 0.66);
  assert.equal(result.mpNetReleased, 36.7);
  // Paridade exata com o trigger PostgreSQL: gross - comm - ship + rebate
  const triggerTransferProfit = Number(
    (
      48.74 -
      result.mlCommissionAmount -
      result.mlShippingCost +
      result.mlPromoRebate
    ).toFixed(2)
  );
  assert.equal(triggerTransferProfit, 36.7);
});

test("frete do comprador pago em total_paid_amount com shipping_amount = 0 (#2000017781704224 e #2000017695858870): usa custo real do vendedor sem gerar falso estorno", () => {
  // 1) Pedido #2000017781704224 (R$ 65,45 + R$ 12,99 comprador => shp_cross_docking = 20,74, sellerCost = 7,75)
  const res1 = reconcileOrderFinancials({
    grossSaleAmount: 65.45,
    orderItemsSaleFeeTotal: 7.85,
    shipmentSellerCost: 7.75,
    shipmentBuyerCreditToSeller: 0,
    saleFeeCampaignRebate: 0,
    payments: [
      {
        id: 172295401720,
        status: "approved",
        transaction_amount: 65.45,
        shipping_amount: 0,
        transaction_details: {
          net_received_amount: 49.85,
          total_paid_amount: 78.44,
        },
        charges_details: [
          {
            name: "shp_cross_docking",
            type: "shipping",
            accounts: { from: "collector", to: "1745333938" },
            amounts: { original: 20.74, refunded: 0 },
          },
          {
            name: "mp_processing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 0.07, refunded: 0 },
          },
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 7.78, refunded: 0 },
          },
        ],
      },
    ],
  });

  assert.equal(res1.mlCommissionAmount, 7.85);
  assert.equal(res1.mlShippingCost, 7.75);
  assert.equal(res1.mlPromoRebate, 0);
  assert.equal(res1.mpNetReleased, 49.85);

  // 2) Pedido #2000017695858870 (R$ 37,49 + estorno sale_fee R$ 0,84 + frete comprador R$ 4,99 com shipping_amount = 0)
  const rebate2 = extractSaleFeeCampaignRebate({
    details: [
      {
        type: "discount",
        items: [{ id: "MLB4728403307", quantity: 1, amounts: { seller: 7.57, total: 8.41 } }],
        supplier: { funding_mode: "sale_fee" },
      },
    ],
  });
  const res2 = reconcileOrderFinancials({
    grossSaleAmount: 37.49,
    orderItemsSaleFeeTotal: 3.47,
    shipmentSellerCost: 6.85,
    shipmentBuyerCreditToSeller: 0,
    saleFeeCampaignRebate: rebate2,
    payments: [
      {
        id: 171519895930,
        status: "approved",
        transaction_amount: 37.49,
        shipping_amount: 0,
        transaction_details: {
          net_received_amount: 27.17,
          total_paid_amount: 47.07,
        },
        charges_details: [
          {
            name: "financing_transfer",
            type: "fee",
            accounts: { from: "payer", to: "collector" },
            amounts: { original: 4.59, refunded: 0 },
          },
          {
            name: "financing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 4.59, refunded: 0 },
          },
          {
            name: "shp_cross_docking",
            type: "shipping",
            accounts: { from: "collector", to: "1745333938" },
            amounts: { original: 11.84, refunded: 0 },
          },
          {
            name: "mp_processing_fee",
            type: "fee",
            accounts: { from: "collector", to: "mp" },
            amounts: { original: 0.83, refunded: 0 },
          },
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 2.64, refunded: 0 },
          },
        ],
      },
    ],
  });

  assert.equal(rebate2, 0.84);
  assert.equal(res2.mlCommissionAmount, 4.31);
  assert.equal(res2.mlShippingCost, 6.85);
  assert.equal(res2.mlPromoRebate, 0.84);
  assert.equal(res2.mpNetReleased, 27.17);
});

test("carrinho multi-item CXDE (nenhum pagamento com shp_* em charges_details): rateia frete único sem duplicar nos 2 itens", () => {
  const finA = reconcileOrderFinancials({
    grossSaleAmount: 60,
    orderItemsSaleFeeTotal: 7.2,
    shipmentSellerCost: 16.4,
    payments: [
      {
        id: 101,
        status: "approved",
        transaction_amount: 60,
        transaction_details: { net_received_amount: 52.8, total_paid_amount: 60 },
        charges_details: [
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 7.2, refunded: 0 },
          },
        ],
      },
    ],
  });

  const finB = reconcileOrderFinancials({
    grossSaleAmount: 40,
    orderItemsSaleFeeTotal: 4.8,
    shipmentSellerCost: 16.4,
    payments: [
      {
        id: 102,
        status: "approved",
        transaction_amount: 40,
        transaction_details: { net_received_amount: 35.2, total_paid_amount: 40 },
        charges_details: [
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 4.8, refunded: 0 },
          },
        ],
      },
    ],
  });

  const buildDraft = (
    id: number,
    gross: number,
    fin: ReturnType<typeof reconcileOrderFinancials>
  ): ExtractedOrderDraft => ({
    ml_order_id: id,
    ml_pack_id: 2000099999999999,
    ml_shipment_id: 48999999999,
    ml_seller_id: "3398590895",
    store_name: "SANTFELICE",
    order_date: "2026-12-01T12:00:00Z",
    shipping_deadline: null,
    status: "paid",
    cancellation_reason: null,
    mlb_id: "MLB1",
    sku: null,
    product_title: "Item Pack CXDE",
    product_thumbnail: null,
    permalink: null,
    quantity: 1,
    buyer_name: "Comprador",
    buyer_document: null,
    is_business_buyer: false,
    gross_sale_amount: gross,
    ml_commission_pct: fin.mlCommissionPct,
    ml_commission_amount: fin.mlCommissionAmount,
    ml_shipping_cost: fin.mlShippingCost,
    ml_promo_rebate: fin.mlPromoRebate,
    mp_net_released: fin.mpNetReleased,
    mp_release_date: null,
    mp_release_status: "pending",
    shipment_fallback_seller_cost: 16.4,
    has_consolidated_pack_payment: false,
    used_shipment_cost_fallback: fin.usedShipmentCostFallback,
  });

  const drafts = [buildDraft(101, 60, finA), buildDraft(102, 40, finB)];
  applyPackShippingProration(drafts);

  // Rateio 60%/40% de R$ 16,40 => R$ 9,84 + R$ 6,56 = R$ 16,40; Repasse total = (52,80 + 35,20) - 16,40 = R$ 71,60
  assert.equal(drafts[0].ml_shipping_cost, 9.84);
  assert.equal(drafts[1].ml_shipping_cost, 6.56);
  assert.equal(drafts[0].mp_net_released, 42.96);
  assert.equal(drafts[1].mp_net_released, 28.64);
});

test("devolução real #2000016296419339 (Eli Alcantara R$ 47,92, comprada 27/11 e devolvida 21/12): zera comissão (R$ 5,75 estornados) e frete (R$ 6,85 estornados) sem recompor sale_fee nem CXDE e marca status returned", () => {
  // Arrange — Pagamento #2000016296419337 DEVOLVIDO (com snapshot antigo net_received_amount: 35.32 no MP)
  const refundedPayments = [
    {
      id: 2000016296419337,
      status: "refunded",
      transaction_amount: 47.92,
      transaction_amount_refunded: 47.92,
      transaction_details: {
        net_received_amount: 35.32,
        total_paid_amount: 47.92,
      },
      charges_details: [
        {
          name: "ml_sale_fee",
          type: "fee",
          accounts: { from: "collector", to: "ml" },
          amounts: { original: 5.75, refunded: 5.75 },
        },
        {
          name: "shp_xd_drop_off",
          type: "shipping",
          accounts: { from: "collector", to: "1745333938" },
          amounts: { original: 6.85, refunded: 6.85 },
        },
      ],
    },
  ];

  // Pós-venda com pacote devolvido em 21/12 13:27 e revisão aberta até quinta-feira ("Já revisei")
  const claimOutcome = evaluateMlClaimReturnOutcome({
    claim: {
      id: 5299988776,
      resource: "order",
      resource_id: 2000016296419339,
      type: "returns",
      stage: "claim",
      status: "opened",
      reason_id: "PDD9904",
    },
    claimReturn: {
      status: "delivered",
      status_money: "refunded",
      shipments: [
        {
          shipment_id: 49111222333,
          status: "delivered",
          destination: { name: "seller_address" },
        },
      ],
    },
    reasonLabel:
      "O comprador disse que chegou em boas condições, mas o comprador não quer mais o produto (PDD9904)",
    hadEnteredTransit: true,
  });

  const resolvedStatus = resolveMlOrderStatus({
    orderStatus: "paid",
    orderTags: ["paid", "delivered"],
    detailedPayments: refundedPayments,
    shipment: { status: "delivered", substatus: null },
    shippedAt: "2026-11-27T15:00:00.000Z",
    claimOutcome,
  });

  const financials = reconcileOrderFinancials({
    grossSaleAmount: 47.92,
    orderItemsSaleFeeTotal: 5.75, // order_items[].sale_fee permanece 5.75 na API /orders/{id}
    shipmentSellerCost: 6.85, // /shipments/48650383755/costs permanece 6.85 no envio de ida
    payments: refundedPayments,
  });

  // Assert
  assert.equal(claimOutcome.outcome, "returned");
  assert.equal(resolvedStatus.status, "returned");
  assert.ok(
    resolvedStatus.cancellationReason?.includes("não quer mais o produto")
  );
  assert.equal(financials.mlCommissionAmount, 0);
  assert.equal(financials.mlCommissionPct, 0);
  assert.equal(financials.mlShippingCost, 0);
  assert.equal(financials.mlPromoRebate, 0);
  assert.equal(financials.mpNetReleased, 0);
  assert.equal(financials.mpReleaseStatus, "cancelled");
});

test("devolução com frete retido pelo ML (defeito) preserva o encargo real de frete no detalhamento mantendo comissão estornada e líquido MP zerado", () => {
  const financials = reconcileOrderFinancials({
    grossSaleAmount: 47.92,
    orderItemsSaleFeeTotal: 5.75,
    shipmentSellerCost: 6.85,
    payments: [
      {
        id: 2000016296419999,
        status: "refunded",
        transaction_amount: 47.92,
        transaction_amount_refunded: 47.92,
        transaction_details: { net_received_amount: 35.32, total_paid_amount: 47.92 },
        charges_details: [
          {
            name: "ml_sale_fee",
            type: "fee",
            accounts: { from: "collector", to: "ml" },
            amounts: { original: 5.75, refunded: 5.75 },
          },
          {
            name: "shp_xd_drop_off",
            type: "shipping",
            accounts: { from: "collector", to: "1745333938" },
            amounts: { original: 6.85, refunded: 0 }, // ML reteve o frete
          },
        ],
      },
    ],
  });

  assert.equal(financials.mlCommissionAmount, 0);
  assert.equal(financials.mlShippingCost, 6.85);
  assert.equal(financials.mpNetReleased, 0);
});

test("Opção 2A: pedido com 1ª tentativa de cartão recusada (rejected) + 2ª estornada (refunded ou bpp_refunded) é detectado como devolvido, enquanto disputa em aberto sem estorno continua válida", () => {
  // 1) Cartão recusado na 1ª tentativa + aprovado e depois devolvido na 2ª tentativa
  assert.equal(
    hasConfirmedPaymentRefund([
      { id: 1, status: "rejected", transaction_amount: 47.92 },
      { id: 2, status: "refunded", transaction_amount: 47.92 },
    ]),
    true
  );

  // 2) Compra Garantida (status approved + status_detail bpp_refunded)
  assert.equal(
    hasConfirmedPaymentRefund([
      { id: 3, status: "approved", status_detail: "bpp_refunded", transaction_amount: 89.9 },
    ]),
    true
  );

  // 3) Disputa/devolução apenas aberta ("A caminho") sem estorno financeiro ainda -> permanece delivered (Opção 2A)
  const openInTransitClaim = evaluateMlClaimReturnOutcome({
    claim: { id: 900, status: "opened", stage: "claim", type: "returns" },
    claimReturn: {
      status: "shipped",
      status_money: "retained",
      shipments: [{ shipment_id: 777, status: "shipped", destination: { name: "seller_address" } }],
    },
    reasonLabel: "Arrependimento",
    hadEnteredTransit: true,
  });
  assert.equal(openInTransitClaim.outcome, "none");

  const stillValidStatus = resolveMlOrderStatus({
    orderStatus: "paid",
    orderTags: ["delivered"],
    detailedPayments: [{ id: 10, status: "in_mediation", transaction_amount: 47.92 }],
    shipment: { status: "delivered" },
    shippedAt: "2026-11-27T15:00:00.000Z",
    claimOutcome: openInTransitClaim,
  });
  assert.equal(stillValidStatus.status, "delivered");
});

test("Opção 3A: computeLastUpdatedSyncWindows cobre últimos 15 dias + período filtrado para capturar em 21/12 devoluções de vendas de 27/11", () => {
  const nowDec21 = Date.parse("2026-12-21T16:15:00.000-03:00");

  // Auto-sync diário (20/12 a 21/12) expande automaticamente para cobrir 15 dias de atualizações (06/12 a 21/12)
  const autoSyncWindows = computeLastUpdatedSyncWindows({
    isoStart: "2026-12-20T00:00:00.000-03:00",
    isoEnd: "2026-12-21T23:59:59.999-03:00",
    nowMs: nowDec21,
  });
  assert.equal(autoSyncWindows.length, 1);
  const dec21ReturnEventMs = Date.parse("2026-12-21T13:27:00.000-03:00");
  assert.ok(Date.parse(autoSyncWindows[0].isoStart) <= Date.parse("2026-12-06T17:00:00.000-03:00"));
  assert.ok(
    dec21ReturnEventMs >= Date.parse(autoSyncWindows[0].isoStart) &&
      dec21ReturnEventMs <= Date.parse(autoSyncWindows[0].isoEnd)
  );

  // Mesmo sincronizando Novembro (01/11 a 30/11) em 21/12, mantém a janela recente de 15 dias (06/12 a 21/12)
  const novSyncWindows = computeLastUpdatedSyncWindows({
    isoStart: "2026-11-01T00:00:00.000-03:00",
    isoEnd: "2026-11-30T23:59:59.999-03:00",
    nowMs: nowDec21,
  });
  assert.equal(novSyncWindows.length, 2);
  assert.ok(
    dec21ReturnEventMs >= Date.parse(novSyncWindows[0].isoStart) &&
      dec21ReturnEventMs <= Date.parse(novSyncWindows[0].isoEnd)
  );
});
