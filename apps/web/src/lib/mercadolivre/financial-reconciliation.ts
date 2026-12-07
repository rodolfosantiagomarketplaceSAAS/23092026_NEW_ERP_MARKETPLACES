import type { MlSaleOrderStatus } from "../../types/ml-sales";

export interface RawFeeDetail {
  type?: string;
  amount?: number;
  fee_payer?: string;
}

export interface RawChargeDetail {
  name?: string;
  type?: string;
  accounts?: { from?: string; to?: string };
  amounts?: { original?: number; refunded?: number };
}

export interface RawOrderDiscountItem {
  id?: string;
  quantity?: number;
  amounts?: {
    total?: number;
    seller?: number;
  };
}

export interface RawOrderDiscountDetail {
  type?: string;
  items?: RawOrderDiscountItem[];
  supplier?: {
    funding_mode?: string;
    offer_id?: string;
  };
}

export interface RawOrderDiscountsResponse {
  details?: RawOrderDiscountDetail[];
}

export interface RawPaymentDetail {
  id: number | string;
  status?: string;
  status_detail?: string;
  transaction_amount?: number;
  shipping_amount?: number;
  shipping_cost?: number;
  coupon_amount?: number;
  marketplace_fee?: number;
  mercadopago_fee?: number;
  net_received_amount?: number;
  money_release_date?: string | null;
  money_release_status?: string | null;
  transaction_details?: {
    net_received_amount?: number;
    total_paid_amount?: number;
  };
  fee_details?: RawFeeDetail[];
  charges_details?: RawChargeDetail[];
}

export interface ExtractedOrderDraft {
  ml_order_id: number;
  ml_pack_id: number | null;
  ml_shipment_id: number | null;
  ml_seller_id: string;
  store_name: string;
  order_date: string;
  shipping_deadline: string | null;
  shipped_at?: string | null;
  delivered_at?: string | null;
  logistic_type?: string | null;
  status: MlSaleOrderStatus;
  cancellation_reason: string | null;
  mlb_id: string;
  sku: string | null;
  product_title: string;
  product_thumbnail: string | null;
  permalink: string | null;
  quantity: number;
  buyer_name: string;
  buyer_document: string | null;
  is_business_buyer: boolean;
  gross_sale_amount: number;
  ml_commission_pct: number;
  ml_commission_amount: number;
  ml_shipping_cost: number;
  ml_promo_rebate: number;
  mp_net_released: number;
  mp_release_date: string | null;
  mp_release_status: string | null;
  shipment_fallback_seller_cost: number;
  has_consolidated_pack_payment: boolean;
  used_shipment_cost_fallback?: boolean;
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function isShippingChargeEntry(chName: string, chType: string): boolean {
  return (
    chType === "shipping" ||
    chName.startsWith("shp_") ||
    chName.includes("shipping")
  );
}

/**
 * Extrai o estorno/subsídio de campanha co-participada com o Mercado Livre (`GET /orders/{id}/discounts`)
 * quando o reembolso ao lojista foi abatido diretamente na comissão (`funding_mode === "sale_fee"`).
 * Exemplo real (#2000016099518793): desconto total R$ 4,16 - vendedor R$ 3,50 = estorno ML +R$ 0,66.
 */
export function extractSaleFeeCampaignRebate(
  discounts?: RawOrderDiscountsResponse | null
): number {
  if (!discounts || !Array.isArray(discounts.details)) return 0;
  let totalRebate = 0;

  for (const detail of discounts.details) {
    const fundingMode = (detail?.supplier?.funding_mode || "").trim().toLowerCase();
    if (fundingMode !== "sale_fee") continue;

    for (const item of detail?.items ?? []) {
      const totalDiscount = Number(item?.amounts?.total ?? 0);
      const sellerDiscount = Number(item?.amounts?.seller ?? 0);
      const mlSubsidy = round2(totalDiscount - sellerDiscount);
      if (mlSubsidy > 0) {
        totalRebate = round2(totalRebate + mlSubsidy);
      }
    }
  }

  return totalRebate;
}

/**
 * Extrai e concilia tarifas ML, frete vendedor (incluindo cobrança logística diferida `CXDE`/`d2c`),
 * coparticipação de frete paga pelo comprador, subsídios de campanha (`sale_fee`) e líquido Mercado Pago.
 *
 * Regras oficiais validadas nos payloads reais do Mercado Livre / Mercado Pago:
 * 1. Quando `charges_details` existe em `/v1/payments/{id}`, ele é o razão contábil do pagamento:
 *    - Juros pagos pelo comprador entram (`from: "payer", to: "collector"`) e saem (`from: "collector", to: "mp"`),
 *      neutralizando-se com saldo zero para o vendedor (nunca devendo inflar a comissão ML).
 *    - Quando `charges_details` NÃO traz encargo `shp_*`, mas `/shipments/{id}/costs` informa `senders[seller].cost > 0`,
 *      o Mercado Livre fatura a tarifa de envio (`CXDE` / envio diferido `d2c`) por fora do pagamento MP —
 *      aplicamos `shipmentSellerCost` e sinalizamos `usedShipmentCostFallback = true` para que `applyPackShippingProration`
 *      nunca duplique frete em carrinhos multi-item (`ml_pack_id`).
 * 2. Em fretes `partially_free` (ex: itens < R$ 79 onde o comprador paga parte do frete), o ML pode debitar o frete cheio
 *    da etiqueta em `shp_cross_docking` e creditar a parte do comprador via `/shipments/{id}/payments` ou direto no
 *    `net_received_amount` (quando `shipping_amount === 0`), mantendo o custo real do vendedor igual a `shipmentSellerCost`.
 * 3. Em campanhas co-participadas com `funding_mode: "sale_fee"`, o ML já entrega `sale_fee` líquido do estorno;
 *    recompomos a comissão bruta contratual (`+rebate`) e expomos `+rebate` em `mlPromoRebate` sem alterar o repasse líquido.
 */
export function reconcileOrderFinancials(params: {
  grossSaleAmount: number;
  orderItemsSaleFeeTotal: number;
  payments: RawPaymentDetail[];
  shipmentSellerCost: number;
  shipmentBuyerCreditToSeller?: number;
  saleFeeCampaignRebate?: number;
}): {
  mlCommissionPct: number;
  mlCommissionAmount: number;
  mlShippingCost: number;
  mlPromoRebate: number;
  mpNetReleased: number;
  mpReleaseDate: string | null;
  mpReleaseStatus: string | null;
  hasConsolidatedPackPayment: boolean;
  usedShipmentCostFallback: boolean;
} {
  const {
    grossSaleAmount,
    orderItemsSaleFeeTotal,
    payments,
    shipmentSellerCost,
    shipmentBuyerCreditToSeller = 0,
    saleFeeCampaignRebate = 0,
  } = params;

  const validPayments = payments.filter(
    (p) =>
      p.status === "approved" ||
      p.status === "accredited" ||
      p.status === "in_mediation" ||
      p.status === "pending" ||
      p.status === "in_process"
  );
  const activePayments = validPayments.length > 0 ? validPayments : payments;

  let collectorCommissionFees = 0;
  let collectorShippingFees = 0;
  let explicitPromoRebate = 0;
  let mpNetSum = 0;
  let hasNetInfo = false;
  let hasDetailedCharges = false;
  let hasShippingChargeInPayments = false;
  let totalPaymentTransactionAmount = 0;
  let mpReleaseDate: string | null = null;
  let mpReleaseStatus: string | null = null;

  for (const p of activePayments) {
    const txAmount = Number(p.transaction_amount || 0);
    const totalPaid = Number(p.transaction_details?.total_paid_amount || 0);
    totalPaymentTransactionAmount += txAmount;

    const netVal =
      p.transaction_details?.net_received_amount ??
      (typeof p.net_received_amount === "number" ? p.net_received_amount : undefined);

    if (typeof netVal === "number" && Number.isFinite(netVal)) {
      mpNetSum += netVal;
      hasNetInfo = true;
    }

    if (p.money_release_date && !mpReleaseDate) {
      mpReleaseDate = p.money_release_date;
    }
    if (p.money_release_status && !mpReleaseStatus) {
      mpReleaseStatus = p.money_release_status;
    }

    if (Array.isArray(p.charges_details) && p.charges_details.length > 0) {
      hasDetailedCharges = true;
      let paymentFeeDebits = 0;
      let paymentShippingDebits = 0;
      let payerFeePassThrough = 0;
      let payerShippingPassThrough = 0;

      for (const ch of p.charges_details) {
        const orig = Number(ch.amounts?.original || 0);
        const refunded = Number(ch.amounts?.refunded || 0);
        const netCharge = Math.max(0, round2(orig - refunded));
        if (netCharge <= 0) continue;

        const fromAcc = (ch.accounts?.from || "").toLowerCase();
        const toAcc = (ch.accounts?.to || "").toLowerCase();
        const chType = (ch.type || "").toLowerCase();
        const chName = (ch.name || "").toLowerCase();
        const isShip = isShippingChargeEntry(chName, chType);

        if (fromAcc === "payer" && toAcc === "collector") {
          if (isShip) {
            payerShippingPassThrough += netCharge;
          } else {
            payerFeePassThrough += netCharge;
          }
          continue;
        }

        if (fromAcc === "collector") {
          if (isShip) {
            paymentShippingDebits += netCharge;
          } else {
            paymentFeeDebits += netCharge;
          }
          continue;
        }

        if (toAcc === "collector" && fromAcc !== "payer") {
          explicitPromoRebate += netCharge;
        }
      }

      if (paymentShippingDebits > 0) {
        hasShippingChargeInPayments = true;
      }

      const embeddedBuyerShip = round2(
        Math.max(0, Number(p.shipping_amount ?? p.shipping_cost ?? 0))
      );

      collectorCommissionFees += Math.max(
        0,
        round2(paymentFeeDebits - payerFeePassThrough)
      );
      collectorShippingFees += Math.max(
        0,
        round2(
          paymentShippingDebits -
            Math.max(payerShippingPassThrough, embeddedBuyerShip)
        )
      );
    } else if (Array.isArray(p.fee_details) && p.fee_details.length > 0) {
      for (const fee of p.fee_details) {
        if (fee.fee_payer && fee.fee_payer !== "collector") continue;
        const amount = Number(fee.amount || 0);
        const type = (fee.type || "").toLowerCase();

        // Ignora juros pagos pelo comprador quando não há charges_details
        if (
          type === "financing_fee" &&
          amount > 0 &&
          totalPaid >= txAmount + amount - 0.05
        ) {
          continue;
        }

        if (amount < 0) {
          explicitPromoRebate += Math.abs(amount);
        } else if (type.includes("shipping") || type.includes("shp")) {
          if (amount > 0) hasShippingChargeInPayments = true;
          collectorShippingFees += amount;
        } else if (
          type.includes("coupon") ||
          type.includes("discount") ||
          type.includes("rebate")
        ) {
          explicitPromoRebate += amount;
        } else {
          collectorCommissionFees += amount;
        }
      }
    } else {
      collectorCommissionFees +=
        Number(p.marketplace_fee || 0) + Number(p.mercadopago_fee || 0);
      const legacyShip = Number(p.shipping_cost || 0);
      if (legacyShip > 0) hasShippingChargeInPayments = true;
      collectorShippingFees += legacyShip;
    }
  }

  // Detecta se o pagamento retornado cobriu um carrinho maior que apenas este pedido
  const hasConsolidatedPackPayment =
    grossSaleAmount > 0 && totalPaymentTransactionAmount > grossSaleAmount * 1.05;

  const paymentRatio =
    hasConsolidatedPackPayment && totalPaymentTransactionAmount > 0
      ? grossSaleAmount / totalPaymentTransactionAmount
      : 1;

  const scaledCollectorCommission = round2(collectorCommissionFees * paymentRatio);
  const scaledCollectorShipping = round2(collectorShippingFees * paymentRatio);
  const scaledExplicitRebate = round2(explicitPromoRebate * paymentRatio);
  const cleanShipmentSellerCost = round2(Math.max(0, shipmentSellerCost));

  // Abate coparticipação de frete paga pelo comprador e creditada ao vendedor em /shipments/{id}/payments
  const cleanBuyerShipCredit = round2(Math.max(0, shipmentBuyerCreditToSeller));
  const excessShippingOverSellerCost =
    cleanShipmentSellerCost >= 0 && scaledCollectorShipping > cleanShipmentSellerCost
      ? round2(scaledCollectorShipping - cleanShipmentSellerCost)
      : 0;
  const appliedBuyerShippingCredit = round2(
    Math.min(cleanBuyerShipCredit, excessShippingOverSellerCost)
  );

  const netOrderShipping = Math.max(
    0,
    round2(scaledCollectorShipping - appliedBuyerShippingCredit)
  );

  // Tarifa de comissão líquida do ML antes de eventual recomposição de subsídio `sale_fee`
  let mlCommissionAmount = round2(
    Math.max(orderItemsSaleFeeTotal, scaledCollectorCommission)
  );

  let mlShippingCost = 0;
  let usedShipmentCostFallback = false;
  let deferredShippingDeductionFromMpNet = 0;

  if (hasDetailedCharges) {
    if (hasShippingChargeInPayments) {
      mlShippingCost = netOrderShipping;
      // Quando o comprador pagou parte do frete no `total_paid_amount` com `shipping_amount === 0`,
      // `shp_*` traz a etiqueta cheia (vendedor + comprador), mas `net_received_amount` já descontou só `cleanShipmentSellerCost`.
      if (
        appliedBuyerShippingCredit === 0 &&
        cleanShipmentSellerCost > 0 &&
        netOrderShipping > cleanShipmentSellerCost &&
        hasNetInfo
      ) {
        const expectedNetAtSellerShipCost = round2(
          grossSaleAmount -
            mlCommissionAmount -
            cleanShipmentSellerCost +
            scaledExplicitRebate
        );
        if (round2(mpNetSum * paymentRatio) >= round2(expectedNetAtSellerShipCost - 0.05)) {
          mlShippingCost = cleanShipmentSellerCost;
        }
      }
    } else if (cleanShipmentSellerCost > 0) {
      // Cobrança diferida de frete no faturamento logístico (`CXDE` / `d2c`), ausente de `charges_details` no MP
      mlShippingCost = cleanShipmentSellerCost;
      usedShipmentCostFallback = true;

      if (hasNetInfo) {
        const mpSumScaled = round2(mpNetSum * paymentRatio + appliedBuyerShippingCredit);
        const netBeforeShipping = round2(
          grossSaleAmount - mlCommissionAmount + scaledExplicitRebate
        );
        if (mpSumScaled >= round2(netBeforeShipping - cleanShipmentSellerCost + 0.05)) {
          deferredShippingDeductionFromMpNet = cleanShipmentSellerCost;
        }
      }
    }
  } else if (netOrderShipping > 0) {
    mlShippingCost = netOrderShipping;
  } else if (cleanShipmentSellerCost > 0) {
    mlShippingCost = cleanShipmentSellerCost;
    usedShipmentCostFallback = true;
  }

  let mlPromoRebate = round2(scaledExplicitRebate);
  let mpNetReleased = hasNetInfo
    ? round2(
        Math.max(
          0,
          mpNetSum * paymentRatio +
            appliedBuyerShippingCredit -
            deferredShippingDeductionFromMpNet
        )
      )
    : round2(grossSaleAmount - mlCommissionAmount - mlShippingCost + mlPromoRebate);

  // Conciliação final exata: garante que (gross - commission - shipping + promo_rebate === mp_net_released)
  if (hasNetInfo && mpNetReleased > 0) {
    const baseWithoutRebate = round2(
      grossSaleAmount - mlCommissionAmount - mlShippingCost
    );
    const diff = round2(mpNetReleased - baseWithoutRebate);

    if (diff >= 0.01) {
      mlPromoRebate = diff;
    } else if (diff <= -0.01) {
      mlPromoRebate = 0;
      const extraCharge = Math.abs(diff);
      if (!hasDetailedCharges && mlShippingCost === 0 && cleanShipmentSellerCost > 0) {
        const shipPart = round2(Math.min(extraCharge, cleanShipmentSellerCost));
        mlShippingCost = shipPart;
        usedShipmentCostFallback = shipPart > 0;
        mlCommissionAmount = round2(mlCommissionAmount + (extraCharge - shipPart));
      } else {
        mlCommissionAmount = round2(mlCommissionAmount + extraCharge);
      }
    } else {
      mlPromoRebate = 0;
    }
  }

  // Campanha co-participada (`funding_mode: "sale_fee"`): recompõe comissão bruta (+R) e expõe estorno (+R),
  // preservando intacto o repasse líquido (`gross - (comm + R) - ship + (rebate + R) === mpNetReleased`).
  const cleanSaleFeeRebate = round2(Math.max(0, saleFeeCampaignRebate));
  const unrecordedSaleFeeRebate = round2(
    Math.max(0, cleanSaleFeeRebate - mlPromoRebate)
  );
  if (unrecordedSaleFeeRebate > 0) {
    mlCommissionAmount = round2(mlCommissionAmount + unrecordedSaleFeeRebate);
    mlPromoRebate = round2(mlPromoRebate + unrecordedSaleFeeRebate);
  }

  if (!mpReleaseStatus) {
    if (mpReleaseDate) {
      mpReleaseStatus = Date.parse(mpReleaseDate) <= Date.now() ? "released" : "pending";
    } else {
      mpReleaseStatus = "pending";
    }
  }

  const mlCommissionPct =
    grossSaleAmount > 0 ? round2((mlCommissionAmount / grossSaleAmount) * 100) : 0;

  return {
    mlCommissionPct,
    mlCommissionAmount,
    mlShippingCost,
    mlPromoRebate,
    mpNetReleased,
    mpReleaseDate,
    mpReleaseStatus,
    hasConsolidatedPackPayment,
    usedShipmentCostFallback,
  };
}

/**
 * Rateio proporcional de frete em carrinhos (`ml_pack_id`) quando 2+ pedidos compartilham
 * o mesmo envio e o ML concentrou o frete em apenas um pedido (ou fallback `CXDE` aplicou o frete do pacote aos itens).
 */
export function applyPackShippingProration(drafts: ExtractedOrderDraft[]): void {
  const byPack = new Map<number, ExtractedOrderDraft[]>();

  for (const d of drafts) {
    if (!d.ml_pack_id) continue;
    if (d.status === "cancelled" || d.status === "returned") continue;
    const list = byPack.get(d.ml_pack_id) ?? [];
    list.push(d);
    byPack.set(d.ml_pack_id, list);
  }

  for (const packOrders of Array.from(byPack.values())) {
    if (packOrders.length <= 1) continue;

    const totalPackGross = packOrders.reduce((acc, o) => acc + o.gross_sale_amount, 0);
    if (totalPackGross <= 0) continue;

    // Se parte do carrinho já teve o frete real debitado diretamente no pagamento (`!used_shipment_cost_fallback`),
    // desfaz o fallback `CXDE` nos irmãos sem encargo `shp_*` antes do rateio para nunca somar duas vezes.
    const hasDirectPaymentShipping = packOrders.some(
      (o) => !o.used_shipment_cost_fallback && o.ml_shipping_cost > 0
    );
    const hasFallbackShipping = packOrders.some(
      (o) => Boolean(o.used_shipment_cost_fallback) && o.ml_shipping_cost > 0
    );

    if (hasDirectPaymentShipping && hasFallbackShipping) {
      for (const o of packOrders) {
        if (o.used_shipment_cost_fallback && o.ml_shipping_cost > 0) {
          o.mp_net_released = round2(o.mp_net_released + o.ml_shipping_cost);
          o.ml_shipping_cost = 0;
          o.used_shipment_cost_fallback = false;
        }
      }
    }

    const ordersWithShipping = packOrders.filter((o) => o.ml_shipping_cost > 0);
    const sumRecordedShipping = round2(
      packOrders.reduce((acc, o) => acc + o.ml_shipping_cost, 0)
    );
    const maxShipmentFallback = round2(
      Math.max(...packOrders.map((o) => o.shipment_fallback_seller_cost))
    );

    const allUsedFallback = packOrders.every(
      (o) => Boolean(o.used_shipment_cost_fallback) && o.ml_shipping_cost > 0
    );

    const isDuplicatedShipmentCost =
      maxShipmentFallback > 0 &&
      (allUsedFallback ||
        (ordersWithShipping.length === packOrders.length &&
          Math.abs(sumRecordedShipping - maxShipmentFallback * packOrders.length) <= 0.05));

    const isConcentratedOnSingleOrder =
      sumRecordedShipping > 0 && ordersWithShipping.length === 1;

    if (!isDuplicatedShipmentCost && !isConcentratedOnSingleOrder) continue;

    const packTotalShipping = isDuplicatedShipmentCost
      ? maxShipmentFallback
      : sumRecordedShipping;

    let allocatedSoFar = 0;
    packOrders.forEach((order, idx) => {
      const oldShipping = order.ml_shipping_cost;
      const newShipping =
        idx === packOrders.length - 1
          ? round2(packTotalShipping - allocatedSoFar)
          : round2(packTotalShipping * (order.gross_sale_amount / totalPackGross));

      allocatedSoFar = round2(allocatedSoFar + newShipping);
      const shippingDelta = round2(newShipping - oldShipping);

      order.ml_shipping_cost = newShipping;
      order.mp_net_released = round2(order.mp_net_released - shippingDelta);
      order.used_shipment_cost_fallback = false;
    });
  }
}
