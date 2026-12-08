import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { MaterialBatch } from "../../../types/insumos";
import {
  doesBatchMatchUiFilter,
  getBatchScopeSpecificity,
  isBatchEligibleForSaleScope,
  simulateScopedFifoAllocation,
} from "../unit-conversions";
import {
  createMaterialBatchSchema,
  updateMaterialBatchSchema,
} from "../../validators/insumos";

const STORE_SANTFELICE = "mercadolivre:3398590895";
const STORE_RN = "mercadolivre:3789736720";
const STORE_SHOPEE = "shopee:99887766";

const SELLER_SOCIEDADE = "11111111-1111-4111-8111-111111111111";
const SELLER_RODOLFO = "22222222-2222-4222-8222-222222222222";
const SELLER_X = "33333333-3333-4333-8333-333333333333";
const SELLER_Y = "44444444-4444-4444-8444-444444444444";

function makeBatch(overrides: Partial<MaterialBatch> & { id: string; codigo_lote: string }): MaterialBatch {
  const qtyInit = overrides.quantidade_inicial ?? 100;
  const qtyCur = overrides.quantidade_atual ?? qtyInit;
  const totalPaid = overrides.custo_total_pago ?? 100;
  return {
    id: overrides.id,
    organization_id: "org-1",
    user_id: "user-1",
    raw_material_id: "mat-spray",
    supplier_id: null,
    fornecedor: "Fornecedor Padrão",
    codigo_lote: overrides.codigo_lote,
    nota_fiscal: null,
    data_compra: overrides.data_compra ?? "2026-12-01",
    custo_total_pago: totalPaid,
    quantidade_inicial: qtyInit,
    quantidade_atual: qtyCur,
    largura_cm: null,
    comprimento_m: null,
    custo_unitario_calculado:
      overrides.custo_unitario_calculado ?? Number((totalPaid / qtyInit).toFixed(6)),
    pedidos_atendidos_count: overrides.pedidos_atendidos_count ?? 0,
    custo_consumido_acumulado: overrides.custo_consumido_acumulado ?? 0,
    target_store_keys: overrides.target_store_keys ?? [],
    target_seller_ids: overrides.target_seller_ids ?? [],
    status: overrides.status ?? "ativo",
    esgotado_em: null,
    legacy_ppf_lot_id: null,
    notas: null,
    created_at: overrides.created_at ?? "2026-12-01T10:00:00.000Z",
    updated_at: "2026-12-01T10:00:00.000Z",
  };
}

describe("PEPS Escopado por Loja e Vendedor (material_batches)", () => {
  it("Exemplo 1: 100 frascos de spray exclusivos para loja SANTFELICE do vendedor SOCIEDADE", () => {
    const loteSociedade = makeBatch({
      id: "b-soc",
      codigo_lote: "SPRAY-SANTFELICE-SOCIEDADE-100",
      quantidade_inicial: 100,
      quantidade_atual: 100,
      custo_total_pago: 150,
      custo_unitario_calculado: 1.5,
      target_store_keys: [STORE_SANTFELICE],
      target_seller_ids: [SELLER_SOCIEDADE],
    });

    assert.equal(getBatchScopeSpecificity(loteSociedade), 3);

    // Venda na SANTFELICE do vendedor SOCIEDADE -> consome normalmente
    const okRes = simulateScopedFifoAllocation({
      batches: [loteSociedade],
      neededQuantity: 2,
      scope: { storeKey: STORE_SANTFELICE, sellerId: SELLER_SOCIEDADE },
    });
    assert.equal(okRes.lines.length, 1);
    assert.equal(okRes.lines[0].isDeficit, false);
    assert.equal(okRes.lines[0].batchId, "b-soc");
    assert.equal(okRes.lines[0].totalCostApplied, 3.0);
    assert.equal(okRes.updatedBatches[0].quantidade_atual, 98);

    // Venda na SANTFELICE mas de OUTRO vendedor (Rodolfo) -> NUNCA toca no lote da SOCIEDADE
    const otherSellerRes = simulateScopedFifoAllocation({
      batches: [loteSociedade],
      neededQuantity: 1,
      scope: { storeKey: STORE_SANTFELICE, sellerId: SELLER_RODOLFO },
    });
    assert.equal(otherSellerRes.lines[0].isDeficit, true);
    assert.equal(otherSellerRes.lines[0].codigoLote, "RUPTURA-SEM-LOTE");
    assert.equal(otherSellerRes.updatedBatches[0].quantidade_atual, 100);

    // Venda do vendedor SOCIEDADE mas na loja RN -> NUNCA toca no lote exclusivo da SANTFELICE
    const otherStoreRes = simulateScopedFifoAllocation({
      batches: [loteSociedade],
      neededQuantity: 1,
      scope: { storeKey: STORE_RN, sellerId: SELLER_SOCIEDADE },
    });
    assert.equal(otherStoreRes.lines[0].isDeficit, true);
    assert.equal(otherStoreRes.updatedBatches[0].quantidade_atual, 100);
  });

  it("Exemplo 2: 1000 frascos de spray para lojas SANTFELICE e RN Películas do vendedor Rodolfo", () => {
    const loteRodolfoMultiLoja = makeBatch({
      id: "b-rod-1000",
      codigo_lote: "SPRAY-SF-RN-RODOLFO-1000",
      quantidade_inicial: 1000,
      quantidade_atual: 1000,
      custo_total_pago: 1200,
      custo_unitario_calculado: 1.2,
      target_store_keys: [STORE_SANTFELICE, STORE_RN],
      target_seller_ids: [SELLER_RODOLFO],
    });

    assert.equal(
      isBatchEligibleForSaleScope(loteRodolfoMultiLoja, {
        storeKey: STORE_SANTFELICE,
        sellerId: SELLER_RODOLFO,
      }),
      true
    );
    assert.equal(
      isBatchEligibleForSaleScope(loteRodolfoMultiLoja, {
        storeKey: STORE_RN,
        sellerId: SELLER_RODOLFO,
      }),
      true
    );
    // Loja Shopee não está incluída nas duas lojas do lote
    assert.equal(
      isBatchEligibleForSaleScope(loteRodolfoMultiLoja, {
        storeKey: STORE_SHOPEE,
        sellerId: SELLER_RODOLFO,
      }),
      false
    );
  });

  it("Exemplo 3: 100 frascos de spray para Loja SANTFELICE das vendas dos vendedores X e Y", () => {
    const loteXeY = makeBatch({
      id: "b-xy-100",
      codigo_lote: "SPRAY-SF-X-Y-100",
      quantidade_inicial: 100,
      quantidade_atual: 100,
      custo_total_pago: 140,
      custo_unitario_calculado: 1.4,
      target_store_keys: [STORE_SANTFELICE],
      target_seller_ids: [SELLER_X, SELLER_Y],
    });

    // Vendedor X na SANTFELICE consome
    const resX = simulateScopedFifoAllocation({
      batches: [loteXeY],
      neededQuantity: 3,
      scope: { storeKey: STORE_SANTFELICE, sellerId: SELLER_X },
    });
    assert.equal(resX.lines[0].isDeficit, false);
    assert.equal(resX.updatedBatches[0].quantidade_atual, 97);

    // Vendedor Y na SANTFELICE consome do saldo restante (97 -> 95)
    const resY = simulateScopedFifoAllocation({
      batches: resX.updatedBatches,
      neededQuantity: 2,
      scope: { storeKey: STORE_SANTFELICE, sellerId: SELLER_Y },
    });
    assert.equal(resY.lines[0].isDeficit, false);
    assert.equal(resY.updatedBatches[0].quantidade_atual, 95);

    // Vendedor Rodolfo na SANTFELICE não pode consumir o lote de X e Y
    const resRodolfo = simulateScopedFifoAllocation({
      batches: resY.updatedBatches,
      neededQuantity: 1,
      scope: { storeKey: STORE_SANTFELICE, sellerId: SELLER_RODOLFO },
    });
    assert.equal(resRodolfo.lines[0].isDeficit, true);
    assert.equal(resRodolfo.updatedBatches[0].quantidade_atual, 95);
  });

  it("Prioriza lote exclusivo do vendedor/loja mesmo que exista lote Uso Geral mais antigo, e faz fallback para Uso Geral quando o exclusivo esgota", () => {
    const loteGeralAntigo = makeBatch({
      id: "b-geral",
      codigo_lote: "LOTE-GERAL-ANTIGO",
      data_compra: "2026-11-01",
      quantidade_inicial: 50,
      quantidade_atual: 50,
      custo_total_pago: 100,
      custo_unitario_calculado: 2.0,
      target_store_keys: [],
      target_seller_ids: [],
    });

    const loteExclusivoNovo = makeBatch({
      id: "b-excl",
      codigo_lote: "LOTE-EXCL-SOCIEDADE",
      data_compra: "2026-12-05",
      quantidade_inicial: 10,
      quantidade_atual: 2, // restam apenas 2 frascos no exclusivo
      custo_total_pago: 15,
      custo_unitario_calculado: 1.5,
      target_store_keys: [STORE_SANTFELICE],
      target_seller_ids: [SELLER_SOCIEDADE],
    });

    // Venda pede 5 frascos: consome os 2 restantes do lote exclusivo (R$ 1,50) + 3 do Uso Geral (R$ 2,00) = R$ 9,00
    const res = simulateScopedFifoAllocation({
      batches: [loteGeralAntigo, loteExclusivoNovo],
      neededQuantity: 5,
      scope: { storeKey: STORE_SANTFELICE, sellerId: SELLER_SOCIEDADE },
    });

    assert.equal(res.lines.length, 2);
    assert.equal(res.lines[0].batchId, "b-excl");
    assert.equal(res.lines[0].quantityConsumed, 2);
    assert.equal(res.lines[1].batchId, "b-geral");
    assert.equal(res.lines[1].quantityConsumed, 3);
    assert.equal(res.totalCost, 9.0);
  });

  it("Venda recém-sincronizada sem vendedor atribuído registra AGUARDANDO-VENDEDOR sem consumir lote restrito a vendedor", () => {
    const loteSociedade = makeBatch({
      id: "b-soc",
      codigo_lote: "LOTE-SOCIEDADE",
      quantidade_atual: 50,
      target_store_keys: [STORE_SANTFELICE],
      target_seller_ids: [SELLER_SOCIEDADE],
    });

    const pendingRes = simulateScopedFifoAllocation({
      batches: [loteSociedade],
      neededQuantity: 1,
      scope: { storeKey: STORE_SANTFELICE, sellerId: null },
    });

    assert.equal(pendingRes.lines.length, 1);
    assert.equal(pendingRes.lines[0].isDeficit, true);
    assert.equal(pendingRes.lines[0].codigoLote, "AGUARDANDO-VENDEDOR");
    assert.equal(pendingRes.updatedBatches[0].quantidade_atual, 50);
  });

  it("Filtros visuais da tela Insumos & Lotes PEPS filtram corretamente por Loja, Vendedor e Uso Geral", () => {
    const bGeral = makeBatch({ id: "1", codigo_lote: "G1" });
    const bSoc = makeBatch({
      id: "2",
      codigo_lote: "S1",
      target_store_keys: [STORE_SANTFELICE],
      target_seller_ids: [SELLER_SOCIEDADE],
    });
    const bRod = makeBatch({
      id: "3",
      codigo_lote: "R1",
      target_store_keys: [STORE_SANTFELICE, STORE_RN],
      target_seller_ids: [SELLER_RODOLFO],
    });

    assert.equal(
      doesBatchMatchUiFilter(bSoc, {
        storeFilter: STORE_SANTFELICE,
        sellerFilter: SELLER_SOCIEDADE,
      }),
      true
    );
    assert.equal(
      doesBatchMatchUiFilter(bRod, {
        storeFilter: STORE_SANTFELICE,
        sellerFilter: SELLER_SOCIEDADE,
      }),
      false
    );
    assert.equal(
      doesBatchMatchUiFilter(bGeral, {
        storeFilter: STORE_SANTFELICE,
        sellerFilter: SELLER_SOCIEDADE,
        includeGeneralFallback: false,
      }),
      false
    );
    assert.equal(
      doesBatchMatchUiFilter(bGeral, {
        storeFilter: STORE_SANTFELICE,
        sellerFilter: SELLER_SOCIEDADE,
        includeGeneralFallback: true,
      }),
      true
    );
  });

  it("Schemas Zod preservam retrocompatibilidade e não apagam target_store_keys/target_seller_ids em PATCH parcial de saldo", () => {
    const created = createMaterialBatchSchema.parse({
      raw_material_id: SELLER_SOCIEDADE,
      codigo_lote: "LOTE-01",
      data_compra: "2026-12-07",
      custo_total_pago: 100,
      quantidade_inicial: 100,
      target_store_keys: [STORE_SANTFELICE, STORE_RN],
      target_seller_ids: [SELLER_RODOLFO],
    });
    assert.deepEqual(created.target_store_keys, [STORE_SANTFELICE, STORE_RN]);
    assert.deepEqual(created.target_seller_ids, [SELLER_RODOLFO]);

    // PATCH apenas de saldo (ajuste de perda) não injeta arrays vazios
    const balanceOnlyPatch = updateMaterialBatchSchema.parse({
      id: SELLER_SOCIEDADE,
      quantidade_atual: 85,
    });
    assert.equal(balanceOnlyPatch.target_store_keys, undefined);
    assert.equal(balanceOnlyPatch.target_seller_ids, undefined);
  });
});
