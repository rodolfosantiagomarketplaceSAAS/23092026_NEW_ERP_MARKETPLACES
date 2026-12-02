import type {
  MaterialBatch,
  ProductRecipeItem,
  RawMaterial,
  RawMaterialBaseUnit,
  RawMaterialCategory,
  RawMaterialCostBucket,
  RecipeMeasureMode,
} from "@/types/insumos";

export function roundNum(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  return Math.round((value + Number.EPSILON) * factor) / factor;
}

export function round2(value: number): number {
  return roundNum(value, 2);
}

export function round4(value: number): number {
  return roundNum(value, 4);
}

export function round10(value: number): number {
  return roundNum(value, 10);
}

/**
 * Converte dimensões de uma bobina (largura em cm x comprimento em metros) para mm².
 * Exemplo: 152 cm x 15 m = 1.520 mm x 15.000 mm = 22.800.000 mm² (22,80 m²).
 */
export function calculateCoilAreaMm2(widthCm: number, lengthMeters: number): number {
  const wMm = Math.max(0, Number(widthCm || 0)) * 10;
  const lMm = Math.max(0, Number(lengthMeters || 0)) * 1000;
  return round4(wMm * lMm);
}

export function linearMetersToMm2(lengthMeters: number, widthCm = 152): number {
  return calculateCoilAreaMm2(Math.max(1, widthCm), Math.max(0, lengthMeters));
}

export function mm2ToLinearMeters(areaMm2: number, widthCm = 152): number {
  const wM = Math.max(0.01, Number(widthCm || 152) / 100);
  const m2 = Math.max(0, Number(areaMm2 || 0)) / 1_000_000;
  return round4(m2 / wM);
}

export function m2ToMm2(areaM2: number): number {
  return round4(Math.max(0, Number(areaM2 || 0)) * 1_000_000);
}

export function mm2ToM2(areaMm2: number): number {
  return round4(Math.max(0, Number(areaMm2 || 0)) / 1_000_000);
}

/**
 * Calcula a quantidade na `unidade_base` consumida por 1 unidade vendida na Ficha Técnica (BOM).
 * Suporta:
 *  - `corte_retangular`: Largura (cm) x Comprimento (cm) x Peças x (1 + Perda%) -> `mm²`
 *  - `comprimento_linear`: Comprimento (cm) x Peças x (1 + Perda%) -> `cm` (ou `mm²` se insumo for bobina)
 *  - `direto`: Quantidade direta na unidade amigável (`m²` p/ `mm2`, `g`, `ml`, `cm` ou `un`)
 */
export function calculateRecipeItemBaseQuantity(params: {
  unidadeBase: RawMaterialBaseUnit;
  modoMedida: RecipeMeasureMode;
  larguraCm?: number | null;
  comprimentoCm?: number | null;
  quantidadeDireta?: number | null;
  multiplicadorPecas?: number | null;
  perdaPct?: number | null;
  larguraPadraoInsumoCm?: number | null;
}): number {
  const pieces = Math.max(0.01, Number(params.multiplicadorPecas || 1));
  const wastePct = Math.min(95, Math.max(0, Number(params.perdaPct || 0)));
  const wasteFactor = 1 + wastePct / 100;

  if (params.modoMedida === "corte_retangular") {
    const wMm = Math.max(0, Number(params.larguraCm || 0)) * 10;
    const lMm = Math.max(0, Number(params.comprimentoCm || 0)) * 10;
    const areaMm2 = wMm * lMm * pieces * wasteFactor;
    if (params.unidadeBase === "mm2") {
      return round4(areaMm2);
    }
    if (params.unidadeBase === "cm") {
      return round4(Math.max(0, Number(params.comprimentoCm || 0)) * pieces * wasteFactor);
    }
    return round4(areaMm2);
  }

  if (params.modoMedida === "comprimento_linear") {
    const lenCm = Math.max(0, Number(params.comprimentoCm || 0));
    if (params.unidadeBase === "mm2") {
      const refWidthMm = Math.max(1, Number(params.larguraPadraoInsumoCm || 152)) * 10;
      const lenMm = lenCm * 10;
      return round4(refWidthMm * lenMm * pieces * wasteFactor);
    }
    return round4(lenCm * pieces * wasteFactor);
  }

  const rawQty = Math.max(0, Number(params.quantidadeDireta || 0));
  if (params.unidadeBase === "mm2") {
    return round4(rawQty * 1_000_000 * pieces * wasteFactor);
  }
  return round4(rawQty * pieces * wasteFactor);
}

export function calculateBatchYieldUnits(
  batchBalanceBase: number,
  itemBaseQuantity: number
): number {
  if (batchBalanceBase <= 0 || itemBaseQuantity <= 0) return 0;
  return Math.floor(batchBalanceBase / itemBaseQuantity);
}

/**
 * Formata uma quantidade na unidade atômica (`mm2`, `g`, `ml`, `cm`, `un`) para leitura humana imediata.
 */
export function formatBaseQuantity(
  value: number,
  unit: RawMaterialBaseUnit,
  options?: { larguraCm?: number | null; compact?: boolean }
): string {
  const v = Number(value || 0);

  if (unit === "mm2") {
    const m2 = v / 1_000_000;
    const m2Fmt = m2.toLocaleString("pt-BR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 3,
    });
    if (!options?.compact && options?.larguraCm && options.larguraCm > 0) {
      const widthM = options.larguraCm / 100;
      const linearMeters = widthM > 0 ? m2 / widthM : 0;
      return `${linearMeters.toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })}m lin. (${m2Fmt} m²)`;
    }
    return `${m2Fmt} m²`;
  }

  if (unit === "g") {
    if (!options?.compact && Math.abs(v) >= 1000) {
      const kg = v / 1000;
      return `${kg.toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })} kg (${v.toLocaleString("pt-BR", { maximumFractionDigits: 0 })} g)`;
    }
    return `${v.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} g`;
  }

  if (unit === "ml") {
    if (!options?.compact && Math.abs(v) >= 1000) {
      const liters = v / 1000;
      return `${liters.toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })} L (${v.toLocaleString("pt-BR", { maximumFractionDigits: 0 })} ml)`;
    }
    return `${v.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} ml`;
  }

  if (unit === "cm") {
    if (!options?.compact && Math.abs(v) >= 100) {
      const m = v / 100;
      return `${m.toLocaleString("pt-BR", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })} m (${v.toLocaleString("pt-BR", { maximumFractionDigits: 0 })} cm)`;
    }
    return `${v.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} cm`;
  }

  return `${v.toLocaleString("pt-BR", { maximumFractionDigits: 2 })} un`;
}

/**
 * Formata o custo unitário em escala comercial compreensível (R$/m², R$/kg, R$/L, R$/m, R$/un).
 */
export function formatCommercialUnitCost(
  unitCostBase: number,
  unit: RawMaterialBaseUnit
): string {
  const c = Number(unitCostBase || 0);

  if (unit === "mm2") {
    const perM2 = c * 1_000_000;
    return `${perM2.toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    })}/m²`;
  }

  if (unit === "g") {
    const perKg = c * 1000;
    return `R$ ${c.toLocaleString("pt-BR", {
      minimumFractionDigits: 3,
      maximumFractionDigits: 4,
    })}/g (${perKg.toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    })}/kg)`;
  }

  if (unit === "ml") {
    const perLiter = c * 1000;
    return `R$ ${c.toLocaleString("pt-BR", {
      minimumFractionDigits: 3,
      maximumFractionDigits: 4,
    })}/ml (${perLiter.toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    })}/L)`;
  }

  if (unit === "cm") {
    const perMeter = c * 100;
    return `${perMeter.toLocaleString("pt-BR", {
      style: "currency",
      currency: "BRL",
    })}/m`;
  }

  return `${c.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  })}/un`;
}

export function getCategoryLabel(
  cat: RawMaterialCategory,
  subcategoria?: string | null
): string {
  if (subcategoria && subcategoria.trim().length > 0) {
    return subcategoria.trim();
  }
  switch (cat) {
    case "bobina_area":
      return "Bobinas / Películas (Área)";
    case "filamento_peso":
      return "Filamentos & Resinas (Peso)";
    case "liquido_volume":
      return "Líquidos & Químicos (ml / L)";
    case "rolo_linear":
      return "Rolos Lineares / Fitas / Bolha";
    case "embalagem_unidade":
      return "Embalagens & Caixas";
    case "acessorio_kit":
      return "Acessórios & Componentes";
    case "impressao_etiqueta":
      return "Impressão & Etiquetas";
    case "outros":
      return "Outros Insumos Gerais";
  }
}

export function getCostBucketLabel(bucket: RawMaterialCostBucket): string {
  switch (bucket) {
    case "material":
      return "Matéria-Prima (Produto)";
    case "packaging":
      return "Embalagem / Caixa / Bolha";
    case "accessories_kit":
      return "Kit Acessórios (Espátula/Spray)";
    case "printing":
      return "Impressão / Etiqueta";
  }
}

export function getDefaultUnitAndBucketForCategory(cat: RawMaterialCategory): {
  unidade_base: RawMaterialBaseUnit;
  cost_bucket: RawMaterialCostBucket;
} {
  switch (cat) {
    case "bobina_area":
      return { unidade_base: "mm2", cost_bucket: "material" };
    case "filamento_peso":
      return { unidade_base: "g", cost_bucket: "material" };
    case "liquido_volume":
      return { unidade_base: "ml", cost_bucket: "accessories_kit" };
    case "rolo_linear":
      return { unidade_base: "cm", cost_bucket: "packaging" };
    case "embalagem_unidade":
      return { unidade_base: "un", cost_bucket: "packaging" };
    case "acessorio_kit":
      return { unidade_base: "un", cost_bucket: "accessories_kit" };
    case "impressao_etiqueta":
      return { unidade_base: "un", cost_bucket: "printing" };
    case "outros":
      return { unidade_base: "un", cost_bucket: "material" };
  }
}

export function findCurrentFifoBatch(batches: MaterialBatch[]): MaterialBatch | null {
  const active = batches
    .filter((b) => b.status === "ativo" && Number(b.quantidade_atual) > 0)
    .sort((a, b) => {
      if (a.data_compra !== b.data_compra) {
        return a.data_compra.localeCompare(b.data_compra);
      }
      return a.created_at.localeCompare(b.created_at);
    });
  return active[0] ?? null;
}

export function computeRecipeCosts(
  items: ProductRecipeItem[],
  materialsById: Map<string, RawMaterial>
): {
  enrichedItems: ProductRecipeItem[];
  totalCost: number;
  buckets: {
    material: number;
    packaging: number;
    accessories_kit: number;
    printing: number;
  };
} {
  const buckets = {
    material: 0,
    packaging: 0,
    accessories_kit: 0,
    printing: 0,
  };

  const enrichedItems = items.map((item) => {
    const mat = materialsById.get(item.raw_material_id) ?? item.raw_material ?? null;
    const unitCost = Number(mat?.custo_unitario_vigente ?? 0);
    const lineCost = round2(Number(item.quantidade_base || 0) * unitCost);
    const bucket = mat?.cost_bucket ?? "material";
    buckets[bucket] = round2(buckets[bucket] + lineCost);

    return {
      ...item,
      raw_material: mat,
      estimated_item_cost: lineCost,
    };
  });

  const totalCost = round2(
    buckets.material + buckets.packaging + buckets.accessories_kit + buckets.printing
  );

  return { enrichedItems, totalCost, buckets };
}
