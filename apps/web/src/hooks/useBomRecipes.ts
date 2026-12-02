"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ProductRecipe, RawMaterial } from "@/types/insumos";

export function useBomRecipes() {
  const [schemaReady, setSchemaReady] = useState(false);
  const [materials, setMaterials] = useState<RawMaterial[]>([]);
  const [recipes, setRecipes] = useState<ProductRecipe[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/insumos/recipes/lite", { cache: "no-store" });
      if (!res.ok) return;
      const json = await res.json();
      if (json.success) {
        setSchemaReady(Boolean(json.schemaReady));
        setMaterials(json.materials ?? []);
        setRecipes(json.recipes ?? []);
      }
    } catch {
      // Silencioso para não interferir em Catálogo / Vendas
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const recipeByListingId = useMemo(() => {
    const map = new Map<string, ProductRecipe>();
    for (const r of recipes) {
      if (r.external_listing_id) {
        map.set(r.external_listing_id.toUpperCase(), r);
      }
    }
    return map;
  }, [recipes]);

  const recipeBySku = useMemo(() => {
    const map = new Map<string, ProductRecipe>();
    for (const r of recipes) {
      if (r.sku) {
        map.set(r.sku.toUpperCase(), r);
      }
    }
    return map;
  }, [recipes]);

  const findRecipe = useCallback(
    (externalIds: string[], sku?: string | null): ProductRecipe | null => {
      for (const ext of externalIds) {
        if (!ext) continue;
        const hit = recipeByListingId.get(ext.toUpperCase());
        if (hit) return hit;
      }
      if (sku && sku !== "SEM-SKU") {
        const skuHit = recipeBySku.get(sku.toUpperCase());
        if (skuHit) return skuHit;
      }
      return null;
    },
    [recipeByListingId, recipeBySku]
  );

  return {
    schemaReady,
    loaded,
    materials,
    recipes,
    findRecipe,
    refresh,
  };
}
