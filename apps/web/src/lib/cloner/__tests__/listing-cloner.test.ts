import assert from "node:assert/strict";
import test from "node:test";
import {
  extractDimensionsFromMlAttributes,
  extractHighResPictures,
  formatMercadoLivreApiError,
  normalizeMlbItemId,
  sanitizeMlAttributesForClone,
} from "../ml-cloner-adapter";
import { clonePublishRequestSchema } from "../../validators/listing-cloner";

test("normalizeMlbItemId normaliza IDs com #, hifen ou apenas digitos para MLB padrao", () => {
  assert.equal(normalizeMlbItemId("#4964711303"), "MLB4964711303");
  assert.equal(normalizeMlbItemId("MLB-4964711303"), "MLB4964711303");
  assert.equal(normalizeMlbItemId("mlb4964711303"), "MLB4964711303");
});

test("sanitizeMlAttributesForClone remove atributos exclusivos de instancia/catalogo e preserva ficha tecnica", () => {
  const { cleanAttributes, filteredOutIds } = sanitizeMlAttributesForClone([
    { id: "BRAND", name: "Marca", value_name: "3M" },
    { id: "PART_NUMBER", name: "Número de peça", value_name: "PPF-PRO-2026" },
    { id: "CATALOG_PRODUCT_ID", name: "Produto Catálogo", value_name: "MLB199999" },
    { id: "USER_PRODUCT_ID", name: "User Product", value_name: "MLBU88888" },
    { id: "SELLER_PACKAGE_WEIGHT", name: "Peso pacote", value_name: "350 g" },
    { id: "AUTO_COMPUTED", name: "Auto", value_name: "X", tags: { read_only: true } },
  ]);

  assert.equal(cleanAttributes.length, 2);
  assert.equal(cleanAttributes[0].id, "BRAND");
  assert.equal(cleanAttributes[0].value_name, "3M");
  assert.equal(cleanAttributes[1].id, "PART_NUMBER");
  assert.ok(filteredOutIds.includes("CATALOG_PRODUCT_ID"));
  assert.ok(filteredOutIds.includes("USER_PRODUCT_ID"));
  assert.ok(filteredOutIds.includes("SELLER_PACKAGE_WEIGHT"));
  assert.ok(filteredOutIds.includes("AUTO_COMPUTED"));
});

test("extractDimensionsFromMlAttributes converte unidades g/kg e mm/cm para pacote Shopee/ERP", () => {
  const dims = extractDimensionsFromMlAttributes([
    { id: "SELLER_PACKAGE_WEIGHT", value_name: "0.45 kg" },
    { id: "SELLER_PACKAGE_LENGTH", value_name: "250 mm" },
    { id: "SELLER_PACKAGE_WIDTH", value_name: "18 cm" },
    { id: "SELLER_PACKAGE_HEIGHT", value_name: "6 cm" },
  ]);

  assert.equal(dims.weight_grams, 450);
  assert.equal(dims.length_cm, 25);
  assert.equal(dims.width_cm, 18);
  assert.equal(dims.height_cm, 6);
  assert.equal(dims.source, "marketplace_attributes");
});

test("extractHighResPictures bloqueia URLs nao confiaveis (anti-SSRF) e preserva secure_url mlstatic", () => {
  const pics = extractHighResPictures(
    [
      { secure_url: "https://http2.mlstatic.com/D_NQ_NP_2X_12345-MLB000_012026-F.jpg" },
      { secure_url: "https://evil-attacker.com/mlstatic.com/fake.jpg" },
      { secure_url: "http://169.254.169.254/latest/meta-data/" },
    ],
    null
  );

  assert.equal(pics.length, 1);
  assert.equal(pics[0], "https://http2.mlstatic.com/D_NQ_NP_2X_12345-MLB000_012026-F.jpg");
});

test("formatMercadoLivreApiError traduz causas tecnicas do ML em mensagem acionavel", () => {
  const parsed = formatMercadoLivreApiError(
    {
      error: "validation_error",
      cause: [
        {
          code: "item.attributes.missing_required",
          message: "Attribute [PART_NUMBER] is required for category MLB271599",
        },
      ],
    },
    400
  );

  assert.equal(parsed.code, "validation_error");
  assert.ok(parsed.message.includes("Atributo obrigatório pendente"));
  assert.equal(parsed.details.length, 1);
});

test("formatMercadoLivreApiError traduz 403 PolicyAgent UNAUTHORIZED com passos acionaveis", () => {
  const parsed = formatMercadoLivreApiError(
    {
      message: "At least one policy returned UNAUTHORIZED.",
      error: "forbidden",
      status: 403,
      blocked_by: "PolicyAgent",
    },
    403
  );

  assert.equal(parsed.code, "ml_policy_unauthorized");
  assert.ok(parsed.message.includes("PolicyAgent: UNAUTHORIZED"));
  assert.equal(parsed.details.length, 3);
});

test("clonePublishRequestSchema valida payload completo de clonagem com seguranca", () => {
  const valid = clonePublishRequestSchema.safeParse({
    source_listing_id: "MLB4964711303",
    target_account_id: "550e8400-e29b-41d4-a716-446655440000",
    title: "Película Protetora PPF Painel Central Automotivo",
    sku: "PPF-PAINEL-01",
    price: 129.9,
    available_quantity: 15,
    category_id: "MLB271599",
    listing_type_id: "gold_pro",
    condition: "new",
    plain_text_description: "Película em TPU regenerativo.",
    pictures: ["https://http2.mlstatic.com/D_NQ_NP_2X_12345-MLB000_012026-F.jpg"],
    attributes: [{ id: "BRAND", name: "Marca", value_name: "3M" }],
    initial_status: "active",
  });

  assert.equal(valid.success, true);
});
