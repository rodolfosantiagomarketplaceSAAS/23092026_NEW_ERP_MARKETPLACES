import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateBatchYieldUnits,
  calculateCoilAreaMm2,
  calculateRecipeItemBaseQuantity,
  computeRecipeCosts,
  findCurrentFifoBatch,
  formatBaseQuantity,
  formatCommercialUnitCost,
  mm2ToM2,
  round2,
} from "../unit-conversions";
import {
  createMaterialBatchSchema,
  upsertProductRecipeSchema,
} from "../../validators/insumos";
import type { MaterialBatch, ProductRecipeItem, RawMaterial } from "@/types/insumos";

test("converte bobina de PPF 152cm x 15m para exatamente 22.800.000 mm² (22,80 m²)", () => {
  const areaMm2 = calculateCoilAreaMm2(152, 15);
  assert.equal(areaMm2, 22_800_000);
  assert.equal(mm2ToM2(areaMm2), 22.8);
  assert.ok(formatBaseQuantity(areaMm2, "mm2", { larguraCm: 152 }).includes("22,80 m²"));
});

test("calcula corte retangular 20cm x 100cm sem erro de arredondamento no custo por mm²", () => {
  const coilMm2 = calculateCoilAreaMm2(152, 15); // 22.800.000 mm²
  const totalPaid = 1800; // R$ 1.800,00
  const unitCostPerMm2 = Number((totalPaid / coilMm2).toFixed(10)); // 0.0000789474

  const cutMm2 = calculateRecipeItemBaseQuantity({
    unidadeBase: "mm2",
    modoMedida: "corte_retangular",
    larguraCm: 20,
    comprimentoCm: 100,
    multiplicadorPecas: 1,
    perdaPct: 0,
  });

  assert.equal(cutMm2, 200_000);
  assert.equal(round2(cutMm2 * unitCostPerMm2), 15.79);
  assert.equal(calculateBatchYieldUnits(coilMm2, cutMm2), 114);
  assert.ok(formatCommercialUnitCost(unitCostPerMm2, "mm2").includes("78,95"));
});

test("calcula rendimento e custo de rolo de Filamento 3D (1kg a R$ 110 para peças de 80g)", () => {
  const spoolGrams = 1000;
  const pieceGrams = calculateRecipeItemBaseQuantity({
    unidadeBase: "g",
    modoMedida: "direto",
    quantidadeDireta: 80,
    multiplicadorPecas: 1,
  });

  assert.equal(pieceGrams, 80);
  assert.equal(calculateBatchYieldUnits(spoolGrams, pieceGrams), 12);
  assert.equal(round2(pieceGrams * (110 / spoolGrams)), 8.8);
});

test("seleciona estritamente o lote ativo mais antigo na fila PEPS (FIFO)", () => {
  const batches: MaterialBatch[] = [
    {
      id: "b-newer",
      organization_id: null,
      user_id: null,
      raw_material_id: "m1",
      supplier_id: null,
      fornecedor: "Fornecedor B",
      codigo_lote: "Rolo PLA #02",
      nota_fiscal: null,
      data_compra: "2026-12-02",
      custo_total_pago: 120,
      quantidade_inicial: 1000,
      quantidade_atual: 1000,
      largura_cm: null,
      comprimento_m: null,
      custo_unitario_calculado: 0.12,
      pedidos_atendidos_count: 0,
      custo_consumido_acumulado: 0,
      status: "ativo",
      esgotado_em: null,
      legacy_ppf_lot_id: null,
      notas: null,
      created_at: "2026-12-02T10:00:00Z",
      updated_at: "2026-12-02T10:00:00Z",
    },
    {
      id: "b-oldest",
      organization_id: null,
      user_id: null,
      raw_material_id: "m1",
      supplier_id: null,
      fornecedor: "Fornecedor A",
      codigo_lote: "Rolo PLA #01",
      nota_fiscal: null,
      data_compra: "2026-11-15",
      custo_total_pago: 110,
      quantidade_inicial: 1000,
      quantidade_atual: 240,
      largura_cm: null,
      comprimento_m: null,
      custo_unitario_calculado: 0.11,
      pedidos_atendidos_count: 9,
      custo_consumido_acumulado: 83.6,
      status: "ativo",
      esgotado_em: null,
      legacy_ppf_lot_id: null,
      notas: null,
      created_at: "2026-11-15T10:00:00Z",
      updated_at: "2026-11-15T10:00:00Z",
    },
    {
      id: "b-exhausted",
      organization_id: null,
      user_id: null,
      raw_material_id: "m1",
      supplier_id: null,
      fornecedor: "Fornecedor A",
      codigo_lote: "Rolo PLA #00",
      nota_fiscal: null,
      data_compra: "2026-10-01",
      custo_total_pago: 100,
      quantidade_inicial: 1000,
      quantidade_atual: 0,
      largura_cm: null,
      comprimento_m: null,
      custo_unitario_calculado: 0.1,
      pedidos_atendidos_count: 12,
      custo_consumido_acumulado: 100,
      status: "esgotado",
      esgotado_em: "2026-11-14T10:00:00Z",
      legacy_ppf_lot_id: null,
      notas: null,
      created_at: "2026-10-01T10:00:00Z",
      updated_at: "2026-11-14T10:00:00Z",
    },
  ];

  const current = findCurrentFifoBatch(batches);
  assert.equal(current?.id, "b-oldest");
  assert.equal(current?.custo_unitario_calculado, 0.11);
});

test("separa corretamente os buckets financeiros da Ficha Técnica (Material, Embalagem e Kit)", () => {
  const mats = new Map<string, RawMaterial>([
    [
      "ppf",
      {
        id: "ppf",
        nome: "PPF Brilho",
        categoria: "bobina_area",
        unidade_base: "mm2",
        cost_bucket: "material",
        custo_unitario_vigente: 0.00008,
      } as RawMaterial,
    ],
    [
      "box",
      {
        id: "box",
        nome: "Caixa Tubo P",
        categoria: "embalagem_unidade",
        unidade_base: "un",
        cost_bucket: "packaging",
        custo_unitario_vigente: 2.35,
      } as RawMaterial,
    ],
    [
      "spray",
      {
        id: "spray",
        nome: "Frasco Spray 30ml + Espátula",
        categoria: "embalagem_unidade",
        unidade_base: "un",
        cost_bucket: "accessories_kit",
        custo_unitario_vigente: 3.4,
      } as RawMaterial,
    ],
  ]);

  const items: ProductRecipeItem[] = [
    {
      id: "i1",
      recipe_id: "r1",
      raw_material_id: "ppf",
      modo_medida: "corte_retangular",
      largura_cm: 20,
      comprimento_cm: 100,
      multiplicador_pecas: 1,
      perda_pct: 0,
      quantidade_base: 200_000,
      ordem: 0,
      notas: null,
      created_at: "",
    },
    {
      id: "i2",
      recipe_id: "r1",
      raw_material_id: "box",
      modo_medida: "direto",
      largura_cm: null,
      comprimento_cm: null,
      multiplicador_pecas: 1,
      perda_pct: 0,
      quantidade_base: 1,
      ordem: 1,
      notas: null,
      created_at: "",
    },
    {
      id: "i3",
      recipe_id: "r1",
      raw_material_id: "spray",
      modo_medida: "direto",
      largura_cm: null,
      comprimento_cm: null,
      multiplicador_pecas: 1,
      perda_pct: 0,
      quantidade_base: 1,
      ordem: 2,
      notas: null,
      created_at: "",
    },
  ];

  const res = computeRecipeCosts(items, mats);
  assert.equal(res.buckets.material, 16);
  assert.equal(res.buckets.packaging, 2.35);
  assert.equal(res.buckets.accessories_kit, 3.4);
  assert.equal(res.totalCost, 21.75);
});

test("valida contratos Zod de lote e receita exigindo MLB ou SKU", () => {
  const invalidRecipe = upsertProductRecipeSchema.safeParse({
    platform: "mercadolivre",
    external_listing_id: "",
    sku: "",
    items: [
      {
        raw_material_id: "550e8400-e29b-41d4-a716-446655440000",
        modo_medida: "direto",
        quantidade_base: 1,
      },
    ],
  });
  assert.equal(invalidRecipe.success, false);

  const validBatch = createMaterialBatchSchema.safeParse({
    raw_material_id: "550e8400-e29b-41d4-a716-446655440000",
    codigo_lote: "Bobina PPF #04",
    data_compra: "2026-12-02",
    custo_total_pago: 1850.5,
    quantidade_inicial: 22800000,
  });
  assert.equal(validBatch.success, true);
});
