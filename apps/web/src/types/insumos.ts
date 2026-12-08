import type { ErpSupplier } from "./erp-products";

export type RawMaterialCategory =
  | "bobina_area"
  | "filamento_peso"
  | "liquido_volume"
  | "rolo_linear"
  | "embalagem_unidade"
  | "acessorio_kit"
  | "impressao_etiqueta"
  | "outros";

export type RawMaterialBaseUnit = "mm2" | "g" | "ml" | "cm" | "un";

export type RawMaterialCostBucket =
  | "material"
  | "packaging"
  | "accessories_kit"
  | "printing";

export type MaterialBatchStatus = "ativo" | "esgotado" | "arquivado";

export type RecipeMeasureMode =
  | "direto"
  | "corte_retangular"
  | "comprimento_linear";

export type RecipePlatform = "mercadolivre" | "shopee" | "universal";

export interface RawMaterial {
  id: string;
  organization_id: string | null;
  user_id: string | null;
  codigo: string | null;
  nome: string;
  categoria: RawMaterialCategory;
  subcategoria: string | null;
  unidade_base: RawMaterialBaseUnit;
  cost_bucket: RawMaterialCostBucket;
  largura_padrao_cm: number | null;
  comprimento_padrao_m: number | null;
  peso_padrao_g: number | null;
  volume_padrao_ml: number | null;
  perda_padrao_pct: number;
  estoque_minimo_alerta: number;
  saldo_total_atual: number;
  deficit_pendente: number;
  custo_unitario_vigente: number;
  legacy_ppf_roll_id: string | null;
  notas: string | null;
  ativo: boolean;
  created_at: string;
  updated_at: string;
  batches?: MaterialBatch[];
  active_batch?: MaterialBatch | null;
}

export interface MaterialBatch {
  id: string;
  organization_id: string | null;
  user_id: string | null;
  raw_material_id: string;
  supplier_id: string | null;
  fornecedor: string | null;
  codigo_lote: string;
  nota_fiscal: string | null;
  data_compra: string;
  custo_total_pago: number;
  quantidade_inicial: number;
  quantidade_atual: number;
  largura_cm: number | null;
  comprimento_m: number | null;
  custo_unitario_calculado: number;
  pedidos_atendidos_count: number;
  custo_consumido_acumulado: number;
  target_store_keys: string[];
  target_seller_ids: string[];
  status: MaterialBatchStatus;
  esgotado_em: string | null;
  legacy_ppf_lot_id: string | null;
  notas: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProductRecipeItem {
  id: string;
  recipe_id: string;
  raw_material_id: string;
  modo_medida: RecipeMeasureMode;
  largura_cm: number | null;
  comprimento_cm: number | null;
  multiplicador_pecas: number;
  perda_pct: number;
  quantidade_base: number;
  ordem: number;
  notas: string | null;
  created_at: string;
  raw_material?: RawMaterial | null;
  estimated_item_cost?: number;
}

export interface ProductRecipe {
  id: string;
  organization_id: string | null;
  user_id: string | null;
  platform: RecipePlatform;
  external_listing_id: string | null;
  variation_id: string;
  sku: string | null;
  titulo_anuncio_snapshot: string | null;
  preco_venda_referencia: number | null;
  taxa_liquida_referencia: number | null;
  ativo: boolean;
  activated_at: string;
  notas: string | null;
  created_at: string;
  updated_at: string;
  items: ProductRecipeItem[];
  computed_bom_cost: number;
  computed_buckets: {
    material: number;
    packaging: number;
    accessories_kit: number;
    printing: number;
  };
}

export interface SaleMaterialConsumption {
  id: string;
  organization_id: string | null;
  user_id: string | null;
  platform: "mercadolivre" | "shopee";
  order_table_id: string | null;
  external_order_id: string;
  order_code_display: string | null;
  order_date: string;
  external_listing_id: string;
  sku: string | null;
  sale_quantity: number;
  recipe_id: string | null;
  recipe_item_id: string | null;
  raw_material_id: string;
  batch_id: string | null;
  is_deficit: boolean;
  codigo_lote_snapshot: string;
  fornecedor_snapshot: string | null;
  insumo_nome_snapshot: string;
  unidade_base_snapshot: RawMaterialBaseUnit;
  cost_bucket: RawMaterialCostBucket;
  quantidade_consumida: number;
  custo_unitario_aplicado: number;
  custo_total_aplicado: number;
  status: "consumed" | "reversed";
  reversed_at: string | null;
  reversal_type: "auto_pre_shipment" | "manual_restock" | "scope_reallocation" | null;
  reversal_reason: string | null;
  created_at: string;
}

export interface BatchTraceabilityOrderHistoryItem {
  id: string;
  platform: "mercadolivre" | "shopee";
  external_order_id: string;
  order_code_display: string | null;
  order_date: string;
  external_listing_id: string;
  sku: string | null;
  product_title: string;
  order_status: string;
  order_store_name?: string | null;
  order_seller_name?: string | null;
  sale_quantity: number;
  quantidade_consumida: number;
  custo_total_aplicado: number;
  gross_sale_amount: number;
  net_operational_profit: number;
  status: "consumed" | "reversed";
  reversal_type: "auto_pre_shipment" | "manual_restock" | "scope_reallocation" | null;
}

export interface BatchTraceabilityDetails {
  batch_id: string;
  codigo_lote: string;
  fornecedor: string | null;
  data_compra: string;
  custo_total_pago: number;
  quantidade_inicial: number;
  quantidade_atual: number;
  target_store_keys?: string[];
  target_seller_ids?: string[];
  consumed_pct: number;
  remaining_pct: number;
  insumo_nome: string;
  insumo_categoria: RawMaterialCategory;
  unidade_base: RawMaterialBaseUnit;
  largura_cm: number | null;
  comprimento_m: number | null;
  status: MaterialBatchStatus;
  orders_served_count: number;
  accumulated_consumed_cost: number;
  orders_gross_revenue: number;
  orders_net_profit: number;
  reversed_lines_count: number;
  history: BatchTraceabilityOrderHistoryItem[];
}

export interface ListingBomCandidate {
  external_listing_id: string;
  platform: "mercadolivre" | "shopee";
  store_key: string | null;
  store_name: string;
  sku: string | null;
  variation_name: string | null;
  channel_label: string | null;
  sibling_listing_ids: string[];
  title: string;
  thumbnail_url: string | null;
  price: number;
  sale_fee_amount: number;
  shipping_cost: number;
  net_receive_estimate: number;
  available_quantity: number;
  sold_quantity: number;
  status: string;
}

export interface InsumosSupplierOption {
  id: string;
  trade_name: string;
  code: string;
}

export interface InsumosStoreOption {
  store_key: string;
  platform: "mercadolivre" | "shopee";
  account_name: string;
}

export interface InsumosSellerOption {
  id: string;
  name: string;
  color_hex: string;
  active: boolean;
}

export interface InsumosOverviewResponse {
  success: boolean;
  schemaReady: boolean;
  batchTargetingSchemaReady?: boolean;
  legacyPpfCount: number;
  materials: RawMaterial[];
  batches: MaterialBatch[];
  recipes: ProductRecipe[];
  listings: ListingBomCandidate[];
  stores: InsumosStoreOption[];
  sellers: InsumosSellerOption[];
  suppliers: InsumosSupplierOption[];
  fullSuppliers: ErpSupplier[];
  alerts: {
    belowMinStockCount: number;
    lowBatchBalanceCount: number;
    deficitMaterialsCount: number;
    listingsWithoutBomCount: number;
  };
  kpis: {
    totalActiveMaterials: number;
    totalActiveBatches: number;
    totalInventoryValue: number;
    totalRecipesConfigured: number;
  };
}
