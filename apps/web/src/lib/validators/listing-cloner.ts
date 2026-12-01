import { z } from "zod";

export const unifiedListingAttributeSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().max(180).optional().default(""),
  value_id: z.string().trim().max(120).nullable().optional(),
  value_name: z.string().trim().max(500).nullable(),
});

export const unifiedSaleTermSchema = z.object({
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().max(180).optional(),
  value_id: z.string().trim().max(120).nullable().optional(),
  value_name: z.string().trim().max(255).nullable(),
});

export const packageDimensionsInputSchema = z.object({
  weight_grams: z.number().min(0).max(500_000).nullable().optional(),
  length_cm: z.number().min(0).max(500).nullable().optional(),
  width_cm: z.number().min(0).max(500).nullable().optional(),
  height_cm: z.number().min(0).max(500).nullable().optional(),
});

export const clonePublishRequestSchema = z.object({
  source_listing_id: z.string().trim().min(2, "Informe o ID do anúncio de origem.").max(80),
  source_platform: z.enum(["mercadolivre", "shopee"]).optional().default("mercadolivre"),
  source_account_id: z.string().uuid().nullable().optional(),
  source_seller_id: z.string().trim().max(80).nullable().optional(),
  target_account_id: z.string().uuid("Selecione uma conta de destino válida."),
  title: z
    .string()
    .trim()
    .min(5, "O título deve ter pelo menos 5 caracteres.")
    .max(150, "O título excede o tamanho máximo permitido."),
  sku: z.string().trim().max(80).nullable().optional(),
  price: z.number().positive("Informe um preço de venda maior que zero.").max(9_999_999),
  available_quantity: z
    .number()
    .int("O estoque deve ser um número inteiro.")
    .min(1, "O estoque inicial deve ser de pelo menos 1 unidade.")
    .max(999_999),
  category_id: z.string().trim().min(1, "Informe a categoria de destino.").max(80),
  listing_type_id: z.enum(["gold_special", "gold_pro"]).default("gold_special"),
  condition: z.enum(["new", "used", "not_specified"]).default("new"),
  free_shipping: z.boolean().optional().default(false),
  plain_text_description: z.string().max(50_000).optional().default(""),
  pictures: z
    .array(z.string().url("URL de imagem inválida.").max(2048))
    .min(1, "O anúncio precisa de pelo menos 1 imagem.")
    .max(12, "Máximo de 12 imagens por anúncio."),
  attributes: z.array(unifiedListingAttributeSchema).max(200).default([]),
  sale_terms: z.array(unifiedSaleTermSchema).max(30).optional().default([]),
  package_dimensions: packageDimensionsInputSchema.optional(),
  shopee_logistics_channel_ids: z.array(z.number().int().positive()).max(30).optional(),
  initial_status: z.enum(["active", "paused"]).default("active"),
  link_erp_product: z.boolean().optional().default(true),
  erp_product_id: z.string().uuid().nullable().optional(),
});

export type ClonePublishValidatedInput = z.infer<typeof clonePublishRequestSchema>;
