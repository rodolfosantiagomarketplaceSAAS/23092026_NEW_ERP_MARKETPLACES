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
  getCategoryLabel,
  linearMetersToMm2,
  mm2ToLinearMeters,
  mm2ToM2,
  round2,
} from "../unit-conversions";
import {
  consumptionActionSchema,
  createMaterialBatchSchema,
  createRawMaterialSchema,
  upsertProductRecipeSchema,
} from "../../validators/insumos";
import type { MaterialBatch, ProductRecipeItem, RawMaterial } from "../../../types/insumos";

test("converte bobina de PPF 152cm x 15m para exatamente 22.800.000 mm² (22,80 m²) e metros lineares", () => {
  const areaMm2 = calculateCoilAreaMm2(152, 15);
  assert.equal(areaMm2, 22_800_000);
  assert.equal(mm2ToM2(areaMm2), 22.8);
  assert.equal(mm2ToLinearMeters(areaMm2, 152), 15);
  assert.equal(linearMetersToMm2(8.5, 152), 12_920_000);
  assert.ok(formatBaseQuantity(areaMm2, "mm2", { larguraCm: 152 }).includes("15,00m lin."));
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

test("suporta líquidos/químicos em ml e Litros (galão 5L p/ frascos spray 30ml) e subcategoria customizada", () => {
  const gallonMl = 5000;
  const paid = 60; // R$ 60,00 por 5L -> R$ 12,00/L -> R$ 0,012/ml
  const unitCostPerMl = paid / gallonMl;

  const sprayMl = calculateRecipeItemBaseQuantity({
    unidadeBase: "ml",
    modoMedida: "direto",
    quantidadeDireta: 30,
    multiplicadorPecas: 1,
  });

  assert.equal(sprayMl, 30);
  assert.equal(calculateBatchYieldUnits(gallonMl, sprayMl), 166);
  assert.equal(round2(sprayMl * unitCostPerMl), 0.36);
  assert.ok(formatBaseQuantity(gallonMl, "ml").includes("5,00 L"));
  assert.ok(formatCommercialUnitCost(unitCostPerMl, "ml").includes("12,00"));
  assert.equal(getCategoryLabel("outros", "Químicos Automotivos"), "Químicos Automotivos");

  const parsedCustom = createRawMaterialSchema.safeParse({
    nome: "Solução Deslizante Concentrada",
    categoria: "liquido_volume",
    subcategoria: "Químicos PPF",
    unidade_base: "ml",
    cost_bucket: "accessories_kit",
    estoque_minimo_alerta: 500,
  });
  assert.equal(parsedCustom.success, true);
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
      target_store_keys: [],
      target_seller_ids: [],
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
      target_store_keys: [],
      target_seller_ids: [],
      status: "ativo",
      esgotado_em: null,
      legacy_ppf_lot_id: null,
      notas: null,
      created_at: "2026-11-15T10:00:00Z",
      updated_at: "2026-11-15T10:00:00Z",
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
        subcategoria: null,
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
        subcategoria: null,
        unidade_base: "un",
        cost_bucket: "packaging",
        custo_unitario_vigente: 2.35,
      } as RawMaterial,
    ],
    [
      "spray",
      {
        id: "spray",
        nome: "Solução 30ml",
        categoria: "liquido_volume",
        subcategoria: null,
        unidade_base: "ml",
        cost_bucket: "accessories_kit",
        custo_unitario_vigente: 0.02,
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
      quantidade_base: 30,
      ordem: 2,
      notas: null,
      created_at: "",
    },
  ];

  const res = computeRecipeCosts(items, mats);
  assert.equal(res.buckets.material, 16);
  assert.equal(res.buckets.packaging, 2.35);
  assert.equal(res.buckets.accessories_kit, 0.6);
  assert.equal(res.totalCost, 18.95);
});

test("valida contratos Zod incluindo irmãos Clássico/Premium e aplicação por período", () => {
  const validRecipeWithSiblings = upsertProductRecipeSchema.safeParse({
    platform: "mercadolivre",
    external_listing_id: "MLB11111111",
    also_apply_to_siblings: ["MLB22222222"],
    items: [
      {
        raw_material_id: "550e8400-e29b-41d4-a716-446655440000",
        modo_medida: "direto",
        quantidade_base: 1,
      },
    ],
  });
  assert.equal(validRecipeWithSiblings.success, true);

  const validPeriodAction = consumptionActionSchema.safeParse({
    action: "apply_period",
    date_from: "2026-12-01",
    date_to: "2026-12-02",
  });
  assert.equal(validPeriodAction.success, true);

  const validBatch = createMaterialBatchSchema.safeParse({
    raw_material_id: "550e8400-e29b-41d4-a716-446655440000",
    codigo_lote: "Bobina PPF #04",
    data_compra: "2026-12-02",
    custo_total_pago: 2799,
    quantidade_inicial: 22800000,
    quantidade_atual: 12920000, // Bobina já aberta!
  });
  assert.equal(validBatch.success, true);
});
