import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildErpOrderUrl,
  buildTelegramSendMessagePayload,
  extractMlWebhookClaimId,
  extractMlWebhookOrderId,
  formatReturnTelegramHtml,
  formatSaleTelegramHtml,
  parseShopeePushEvent,
  resolveStoreDisplayAlias,
} from "@/lib/telegram-alerts";

describe("Telegram Operational Alerts (Multi-CNPJ ML & Shopee)", () => {
  it("formata o template HTML de Nova Venda escapando caracteres especiais com segurança", () => {
    const html = formatSaleTelegramHtml({
      storeAlias: "ML - SANTFELICE",
      orderId: "2000016375455089",
      productTitle: "Película <PPF> Farol & Lanterna",
      quantity: 2,
      totalAmount: 149.9,
      shippingType: "Mercado Envios Full",
    });

    assert.ok(html.includes("🟢 <b>NOVA VENDA | ML - SANTFELICE</b>"));
    assert.ok(html.includes("<b>Pedido:</b> <code>#2000016375455089</code>"));
    assert.ok(
      html.includes("<b>Item:</b> Película &lt;PPF&gt; Farol &amp; Lanterna (x2)")
    );
    assert.ok(html.includes("<b>Total:</b> R$ 149,90"));
    assert.ok(html.includes("<b>Envio:</b> Mercado Envios Full"));
  });

  it("formata o template HTML de Devolução / Reclamação com pedido, protocolo, motivo e prazo", () => {
    const html = formatReturnTelegramHtml({
      storeAlias: "ML - RN Películas",
      orderId: "2000016099518793",
      claimId: "5298877665",
      productTitle: "Kit PPF Interno Creta",
      reason: "Produto diferente do anunciado (PDD9939)",
      deadlineOrStatus: "Reclamação Aberta • Prazo: 10/12/2026, 18:00",
    });

    assert.ok(html.includes("🚨 <b>DEVOLUÇÃO / RECLAMAÇÃO | ML - RN Películas</b>"));
    assert.ok(
      html.includes(
        "<b>Pedido:</b> <code>#2000016099518793</code> | <b>Protocolo:</b> <code>#5298877665</code>"
      )
    );
    assert.ok(html.includes("<b>Motivo:</b> Produto diferente do anunciado (PDD9939)"));
  });

  it("monta payload sendMessage com message_thread_id e botão inline apontando para Gestão Diária", () => {
    const url = buildErpOrderUrl(
      "2000016375455089",
      "sale",
      "https://erp.minhaempresa.com.br/"
    );
    assert.equal(
      url,
      "https://erp.minhaempresa.com.br/vendas/gestao-diaria?q=2000016375455089"
    );

    const payload = buildTelegramSendMessagePayload({
      chatId: "-1002233445566",
      topicId: 12,
      htmlText: "<b>Teste</b>",
      orderUrl: url,
    });

    assert.equal(payload.chat_id, "-1002233445566");
    assert.equal(payload.message_thread_id, 12);
    assert.equal(payload.parse_mode, "HTML");

    // Fallback seguro quando testado a partir de localhost (evita HTTP 400 na API do Telegram)
    const localFallbackUrl = buildErpOrderUrl(
      "251208ABC",
      "return",
      "http://localhost:3000"
    );
    assert.ok(localFallbackUrl.startsWith("https://"));
    assert.ok(localFallbackUrl.includes("q=251208ABC"));
    assert.ok(localFallbackUrl.includes("tab=returns"));
  });

  it("extrai IDs de pedidos (orders_v2) e reclamações (claims) do Mercado Livre", () => {
    assert.equal(
      extractMlWebhookOrderId("orders_v2", "/orders/2000016375455089"),
      "2000016375455089"
    );
    assert.equal(
      extractMlWebhookClaimId("claims", "/post-purchase/v1/claims/5291234567"),
      "5291234567"
    );
    assert.equal(
      extractMlWebhookClaimId("claims", "/v1/claims/5299999999"),
      "5299999999"
    );
    assert.equal(extractMlWebhookClaimId("items", "/items/MLB123456"), null);
  });

  it("classifica eventos Push da Shopee Open Platform V2 para as 2 contas Shopee", () => {
    const saleEvt = parseShopeePushEvent({
      code: 3,
      shop_id: 88776655,
      data: { ordersn: "261208XYZ99", status: "READY_TO_SHIP" },
    });
    assert.equal(saleEvt.kind, "sale");
    assert.equal(saleEvt.shopId, "88776655");
    assert.equal(saleEvt.orderSn, "261208XYZ99");

    const returnEvt = parseShopeePushEvent({
      code: 29,
      shop_id: 99887766,
      data: { returnsn: "RET2026120801", ordersn: "261208XYZ99", status: "REQUESTED" },
    });
    assert.equal(returnEvt.kind, "return");
    assert.equal(returnEvt.shopId, "99887766");
    assert.equal(returnEvt.returnSn, "RET2026120801");

    const unpaidEvt = parseShopeePushEvent({
      code: 3,
      shop_id: 88776655,
      data: { ordersn: "261208UNPAID", status: "UNPAID" },
    });
    assert.equal(unpaidEvt.kind, "ignored");
  });

  it("resolve apelidos personalizados das 4 lojas conectadas (2 ML + 2 Shopee)", () => {
    const aliases = {
      "mercadolivre:3398590895": "ML - CNPJ SANTFELICE",
      "mercadolivre:3789736720": "ML - CNPJ RN Películas",
      "shopee:111222": "Shopee - Conta 1",
      "222333": "Shopee - Conta 2",
    };

    assert.equal(
      resolveStoreDisplayAlias({
        storeAliases: aliases,
        platform: "mercadolivre",
        storeId: "3398590895",
      }),
      "ML - CNPJ SANTFELICE"
    );
    assert.equal(
      resolveStoreDisplayAlias({
        storeAliases: aliases,
        platform: "shopee",
        storeId: "222333",
      }),
      "Shopee - Conta 2"
    );
  });
});
