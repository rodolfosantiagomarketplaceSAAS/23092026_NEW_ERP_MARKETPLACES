import { z } from "zod";

export const rawMaterialCategorySchema = z.enum([
  "bobina_area",
  "filamento_peso",
  "liquido_volume",
  "rolo_linear",
  "embalagem_unidade",
  "acessorio_kit",
  "impressao_etiqueta",
  "outros",
]);

export const rawMaterialBaseUnitSchema = z.enum(["mm2", "g", "ml", "cm", "un"]);

export const rawMaterialCostBucketSchema = z.enum([
  "material",
  "packaging",
  "accessories_kit",
  "printing",
]);

export const batchTargetStoreKeysSchema = z
  .array(z.string().trim().min(1).max(120))
  .max(50, "Selecione no máximo 50 lojas por lote.");

export const batchTargetSellerIdsSchema = z
  .array(z.string().uuid("Vendedor selecionado inválido."))
  .max(50, "Selecione no máximo 50 vendedores por lote.");

export const createRawMaterialSchema = z.object({
  codigo: z.string().trim().max(48).optional().nullable(),
  nome: z.string().trim().min(2, "Informe o nome do insumo.").max(180),
  categoria: rawMaterialCategorySchema,
  subcategoria: z.string().trim().max(80).optional().nullable(),
  unidade_base: rawMaterialBaseUnitSchema,
  cost_bucket: rawMaterialCostBucketSchema.default("material"),
  largura_padrao_cm: z.number().positive().max(10000).optional().nullable(),
  comprimento_padrao_m: z.number().positive().max(100000).optional().nullable(),
  peso_padrao_g: z.number().positive().max(10000000).optional().nullable(),
  volume_padrao_ml: z.number().positive().max(10000000).optional().nullable(),
  perda_padrao_pct: z.number().min(0).max(95).default(0),
  estoque_minimo_alerta: z.number().min(0).default(0),
  notas: z.string().trim().max(1000).optional().nullable(),
  ativo: z.boolean().default(true),
  initial_batch: z
    .object({
      codigo_lote: z.string().trim().min(1).max(80),
      data_compra: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      supplier_id: z.string().uuid().optional().nullable(),
      fornecedor: z.string().trim().max(160).optional().nullable(),
      nota_fiscal: z.string().trim().max(64).optional().nullable(),
      custo_total_pago: z.number().min(0),
      quantidade_inicial: z.number().positive(),
      quantidade_atual: z.number().min(0).optional(),
      largura_cm: z.number().positive().optional().nullable(),
      comprimento_m: z.number().positive().optional().nullable(),
      target_store_keys: batchTargetStoreKeysSchema.optional().default([]),
      target_seller_ids: batchTargetSellerIdsSchema.optional().default([]),
    })
    .optional()
    .nullable(),
});

export const updateRawMaterialSchema = createRawMaterialSchema
  .omit({ initial_batch: true })
  .partial()
  .extend({
    id: z.string().uuid("ID do insumo inválido."),
  });

export const createMaterialBatchSchema = z.object({
  raw_material_id: z.string().uuid("Selecione o insumo."),
  codigo_lote: z.string().trim().min(1, "Informe a identificação do lote/bobina.").max(80),
  data_compra: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida (AAAA-MM-DD)."),
  supplier_id: z.string().uuid().optional().nullable(),
  fornecedor: z.string().trim().max(160).optional().nullable(),
  nota_fiscal: z.string().trim().max(64).optional().nullable(),
  custo_total_pago: z.number().min(0, "Informe o valor pago."),
  quantidade_inicial: z.number().positive("A quantidade inicial deve ser maior que zero."),
  quantidade_atual: z.number().min(0).optional(),
  largura_cm: z.number().positive().optional().nullable(),
  comprimento_m: z.number().positive().optional().nullable(),
  target_store_keys: batchTargetStoreKeysSchema.optional().default([]),
  target_seller_ids: batchTargetSellerIdsSchema.optional().default([]),
  notas: z.string().trim().max(1000).optional().nullable(),
});

export const updateMaterialBatchSchema = z.object({
  id: z.string().uuid(),
  codigo_lote: z.string().trim().min(1).max(80).optional(),
  data_compra: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  supplier_id: z.string().uuid().optional().nullable(),
  fornecedor: z.string().trim().max(160).optional().nullable(),
  nota_fiscal: z.string().trim().max(64).optional().nullable(),
  custo_total_pago: z.number().min(0).optional(),
  quantidade_inicial: z.number().positive().optional(),
  quantidade_atual: z.number().min(0).optional(),
  largura_cm: z.number().positive().optional().nullable(),
  comprimento_m: z.number().positive().optional().nullable(),
  target_store_keys: batchTargetStoreKeysSchema.optional(),
  target_seller_ids: batchTargetSellerIdsSchema.optional(),
  status: z.enum(["ativo", "esgotado", "arquivado"]).optional(),
  notas: z.string().trim().max(1000).optional().nullable(),
});

export const recipeItemInputSchema = z.object({
  raw_material_id: z.string().uuid("Insumo inválido."),
  modo_medida: z.enum(["direto", "corte_retangular", "comprimento_linear"]).default("direto"),
  largura_cm: z.number().positive().optional().nullable(),
  comprimento_cm: z.number().positive().optional().nullable(),
  multiplicador_pecas: z.number().positive().default(1),
  perda_pct: z.number().min(0).max(95).default(0),
  quantidade_base: z.number().positive("Quantidade consumida deve ser maior que zero."),
  ordem: z.number().int().min(0).default(0),
  notas: z.string().trim().max(500).optional().nullable(),
});

export const upsertProductRecipeSchema = z
  .object({
    id: z.string().uuid().optional().nullable(),
    platform: z.enum(["mercadolivre", "shopee", "universal"]).default("mercadolivre"),
    external_listing_id: z.string().trim().max(64).optional().nullable(),
    variation_id: z.string().trim().max(64).default(""),
    sku: z.string().trim().max(80).optional().nullable(),
    titulo_anuncio_snapshot: z.string().trim().max(300).optional().nullable(),
    preco_venda_referencia: z.number().min(0).optional().nullable(),
    taxa_liquida_referencia: z.number().min(0).optional().nullable(),
    ativo: z.boolean().default(true),
    sync_cost_template: z.boolean().default(true),
    also_apply_to_siblings: z.array(z.string().trim().min(1).max(64)).optional().default([]),
    notas: z.string().trim().max(1000).optional().nullable(),
    items: z.array(recipeItemInputSchema).min(1, "Adicione ao menos 1 insumo na Ficha Técnica."),
  })
  .refine(
    (data) =>
      Boolean(data.external_listing_id && data.external_listing_id.trim().length > 0) ||
      Boolean(data.sku && data.sku.trim().length > 0),
    {
      message: "Informe o código do anúncio (MLB / Item Shopee) ou o SKU.",
      path: ["external_listing_id"],
    }
  );

export const cloneProductRecipeSchema = z.object({
  source_recipe_id: z.string().uuid("Selecione a receita de origem."),
  targets: z
    .array(
      z.object({
        platform: z.enum(["mercadolivre", "shopee", "universal"]),
        external_listing_id: z.string().trim().max(64).optional().nullable(),
        variation_id: z.string().trim().max(64).default(""),
        sku: z.string().trim().max(80).optional().nullable(),
        titulo_anuncio_snapshot: z.string().trim().max(300).optional().nullable(),
        preco_venda_referencia: z.number().min(0).optional().nullable(),
        taxa_liquida_referencia: z.number().min(0).optional().nullable(),
      })
    )
    .min(1, "Selecione ao menos 1 anúncio/SKU de destino."),
  sync_cost_template: z.boolean().default(true),
});

export const consumptionActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("restock"),
    consumption_id: z.string().uuid(),
    reason: z.string().trim().max(300).optional(),
  }),
  z.object({
    action: z.literal("process_order"),
    platform: z.enum(["mercadolivre", "shopee"]),
    order_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal("apply_period"),
    date_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    date_to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  }),
]);
