-- ==============================================================================
-- SAAS DE GESTÃO DE MARKETPLACES E ERP (PADRÃO TINY, BLING & SAP)
-- Migration: 20261202120000_expand_raw_materials_categories_units_and_batch_ops.sql
-- Módulo: Expansão de Tipos de Insumos (Líquidos ml/L, Lineares m/cm, Kits, Impressão
--         e Outros Customizados) + Ajuste de Lote + Aplicação de BOM em Período (RPC)
--
-- GARANTIA DE ZERO REGRESSÃO:
--   1. 100% compatível com dados já gravados em `raw_materials`, `material_batches`,
--      `product_recipes` e `sale_material_consumptions`.
--   2. Amplia os CHECK constraints de `categoria` e `unidade_base` de forma não-destrutiva.
--   3. Adiciona RPC `fn_process_period_sales_bom_fifo` para aplicar Fichas Técnicas em lote
--      nas vendas de um período (idempotente, sem duplicar baixas).
-- ==============================================================================

-- 1. Adiciona subcategoria/tipo livre opcional em `raw_materials`
ALTER TABLE public.raw_materials
    ADD COLUMN IF NOT EXISTS subcategoria VARCHAR(80),
    ADD COLUMN IF NOT EXISTS volume_padrao_ml NUMERIC(12, 2)
        CHECK (volume_padrao_ml IS NULL OR volume_padrao_ml > 0);

-- 2. Amplia `categoria` e `unidade_base` em `raw_materials` preservando valores existentes
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT con.conname
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = 'public'
          AND rel.relname = 'raw_materials'
          AND con.contype = 'c'
          AND (
              pg_get_constraintdef(con.oid) ILIKE '%categoria%'
              OR pg_get_constraintdef(con.oid) ILIKE '%unidade_base%'
          )
    LOOP
        EXECUTE format('ALTER TABLE public.raw_materials DROP CONSTRAINT IF EXISTS %I', r.conname);
    END LOOP;
END $$;

ALTER TABLE public.raw_materials
    ADD CONSTRAINT chk_raw_materials_categoria_v2
        CHECK (
            categoria IN (
                'bobina_area',
                'filamento_peso',
                'liquido_volume',
                'rolo_linear',
                'embalagem_unidade',
                'acessorio_kit',
                'impressao_etiqueta',
                'outros'
            )
        ),
    ADD CONSTRAINT chk_raw_materials_unidade_base_v2
        CHECK (unidade_base IN ('mm2', 'g', 'ml', 'cm', 'un'));

-- 3. RPC TRANSACIONAL: APLICAR FICHA TÉCNICA (BOM) EM VENDAS DE UM PERÍODO (IDEMPOTENTE)
--    Útil quando o gestor cadastra uma nova Ficha Técnica hoje e quer apurar e baixar os
--    pedidos que entraram mais cedo no dia/semana, em 1 única chamada rápida no PostgreSQL.
CREATE OR REPLACE FUNCTION public.fn_process_period_sales_bom_fifo(
    p_organization_id UUID,
    p_user_id UUID,
    p_from_date DATE,
    p_to_date DATE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_start TIMESTAMPTZ := (p_from_date::TEXT || ' 00:00:00 America/Sao_Paulo')::TIMESTAMPTZ;
    v_end   TIMESTAMPTZ := (p_to_date::TEXT   || ' 23:59:59.999 America/Sao_Paulo')::TIMESTAMPTZ;
    v_ord RECORD;
    v_res JSONB;
    v_action TEXT;
    v_consumed_count INTEGER := 0;
    v_already_count INTEGER := 0;
    v_no_recipe_count INTEGER := 0;
BEGIN
    -- Processa vendas unificadas (ML + Shopee) em ordem cronológica estrita (`order_date ASC`)
    FOR v_ord IN
        SELECT
            'mercadolivre'::TEXT AS platform,
            o.id AS order_table_id,
            o.ml_order_id::TEXT AS external_order_id,
            o.ml_order_id::TEXT AS order_code_display,
            o.order_date,
            o.status,
            o.shipped_at,
            o.mlb_id AS external_listing_id,
            ''::TEXT AS variation_id,
            COALESCE(o.sku, '') AS sku,
            o.quantity,
            o.costs_manually_edited
        FROM public.ml_sales_orders o
        WHERE o.order_date >= v_start
          AND o.order_date <= v_end
          AND o.status IN ('paid', 'shipped', 'delivered')
          AND (
              (p_organization_id IS NOT NULL AND o.organization_id = p_organization_id)
              OR (p_organization_id IS NULL AND o.organization_id IS NULL AND o.user_id = p_user_id)
          )

        UNION ALL

        SELECT
            'shopee'::TEXT AS platform,
            s.id AS order_table_id,
            s.order_line_key AS external_order_id,
            s.order_sn AS order_code_display,
            s.order_date,
            s.status,
            s.shipped_at,
            s.item_id AS external_listing_id,
            COALESCE(s.model_id, '') AS variation_id,
            COALESCE(s.sku, '') AS sku,
            s.quantity,
            s.costs_manually_edited
        FROM public.shopee_sales_orders s
        WHERE s.order_date >= v_start
          AND s.order_date <= v_end
          AND s.status IN ('paid', 'shipped', 'delivered')
          AND (
              (p_organization_id IS NOT NULL AND s.organization_id = p_organization_id)
              OR (p_organization_id IS NULL AND s.organization_id IS NULL AND s.user_id = p_user_id)
          )

        ORDER BY order_date ASC
    LOOP
        v_res := public.fn_process_sale_bom_fifo(
            p_organization_id,
            p_user_id,
            v_ord.platform,
            v_ord.order_table_id,
            v_ord.external_order_id,
            v_ord.order_code_display,
            v_ord.order_date,
            v_ord.status,
            v_ord.shipped_at,
            v_ord.external_listing_id,
            v_ord.variation_id,
            v_ord.sku,
            v_ord.quantity,
            v_ord.costs_manually_edited,
            true -- p_force_retroactive = true dentro da janela escolhida pelo usuário
        );

        v_action := COALESCE(v_res->>'action', '');
        IF v_action = 'consumed' THEN
            v_consumed_count := v_consumed_count + 1;
        ELSIF v_action = 'already_consumed' THEN
            v_already_count := v_already_count + 1;
        ELSIF v_action = 'no_recipe' THEN
            v_no_recipe_count := v_no_recipe_count + 1;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'consumed_orders', v_consumed_count,
        'already_processed_orders', v_already_count,
        'without_recipe_orders', v_no_recipe_count
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_process_period_sales_bom_fifo(UUID, UUID, DATE, DATE)
    TO authenticated, service_role;
