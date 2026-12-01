export type CloneMarketplacePlatform = "mercadolivre" | "shopee";

export type CloneInitialStatus = "active" | "paused";

export interface UnifiedListingAttribute {
  id: string;
  name: string;
  value_id?: string | null;
  value_name: string | null;
}

export interface UnifiedSaleTerm {
  id: string;
  name?: string;
  value_id?: string | null;
  value_name: string | null;
}

export interface UnifiedPackageDimensions {
  weight_grams: number | null;
  length_cm: number | null;
  width_cm: number | null;
  height_cm: number | null;
  source: "erp_product" | "marketplace_attributes" | "manual";
}

export interface UnifiedErpLinkContext {
  link_id: string;
  product_id: string;
  product_sku: string;
  product_name: string;
  product_type: "simple" | "ppf_piece" | "kit";
  quantity_per_sale: number;
  auto_sync_cost_template: boolean;
  computed_total_cost: number;
}

export interface UnifiedListingDraft {
  source_platform: CloneMarketplacePlatform;
  source_listing_id: string;
  source_account_id: string | null;
  source_seller_id: string | null;
  source_store_name: string | null;
  source_permalink: string | null;
  title: string;
  family_name: string | null;
  is_user_product_model: boolean;
  sku: string | null;
  price: number;
  available_quantity: number;
  category_id: string;
  category_name: string | null;
  domain_id: string | null;
  listing_type_id: "gold_special" | "gold_pro";
  condition: "new" | "used" | "not_specified";
  currency_id: string;
  free_shipping: boolean;
  plain_text_description: string;
  pictures: string[];
  attributes: UnifiedListingAttribute[];
  filtered_out_attribute_ids: string[];
  sale_terms: UnifiedSaleTerm[];
  package_dimensions: UnifiedPackageDimensions;
  erp_context: UnifiedErpLinkContext | null;
}

export interface AllowedAttributeOption {
  id: string;
  name: string;
}

export interface RequiredCategoryAttributeStatus {
  id: string;
  name: string;
  value_type?: string;
  required: boolean;
  filled: boolean;
  current_value: string;
  value_id?: string | null;
  allowed_values?: AllowedAttributeOption[];
  hint?: string | null;
}

export interface ShopeeCategoryRecommendation {
  category_id: number;
  category_name?: string;
}

export interface ShopeeLogisticsChannelOption {
  logistics_channel_id: number;
  logistics_channel_name: string;
  enabled: boolean;
}

export interface TargetValidationSummary {
  target_platform: CloneMarketplacePlatform;
  target_account_id: string | null;
  target_store_name: string | null;
  category_id: string;
  category_name: string | null;
  all_required_complete: boolean;
  missing_required_count: number;
  required_attributes: RequiredCategoryAttributeStatus[];
  read_only_attribute_ids: string[];
  shopee_recommended_categories?: ShopeeCategoryRecommendation[];
  shopee_logistics_channels?: ShopeeLogisticsChannelOption[];
  warnings: string[];
}

export interface CloneTargetAccountOption {
  id: string;
  platform: CloneMarketplacePlatform;
  seller_id: string;
  account_name: string;
  store_key: string;
  status: "online" | "expired" | "reauth_required";
  is_same_as_source: boolean;
}

export interface ClonePreviewResponse {
  success: boolean;
  draft: UnifiedListingDraft;
  validation: TargetValidationSummary;
  available_target_accounts: CloneTargetAccountOption[];
}

export interface ClonePublishRequestPayload {
  source_listing_id: string;
  source_platform?: CloneMarketplacePlatform;
  source_account_id?: string | null;
  source_seller_id?: string | null;
  target_account_id: string;
  title: string;
  sku?: string | null;
  price: number;
  available_quantity: number;
  category_id: string;
  listing_type_id: "gold_special" | "gold_pro";
  condition: "new" | "used" | "not_specified";
  free_shipping?: boolean;
  plain_text_description: string;
  pictures: string[];
  attributes: UnifiedListingAttribute[];
  sale_terms?: UnifiedSaleTerm[];
  package_dimensions?: {
    weight_grams?: number | null;
    length_cm?: number | null;
    width_cm?: number | null;
    height_cm?: number | null;
  };
  shopee_logistics_channel_ids?: number[];
  initial_status: CloneInitialStatus;
  link_erp_product?: boolean;
  erp_product_id?: string | null;
}

export interface ClonePublishResponse {
  success: boolean;
  created_external_id?: string;
  created_permalink?: string;
  target_platform?: CloneMarketplacePlatform;
  target_store_name?: string;
  initial_status?: CloneInitialStatus;
  erp_linked?: boolean;
  log_id?: string | null;
  warnings?: string[];
  error?: string;
  error_code?: string;
  error_details?: string[];
}
