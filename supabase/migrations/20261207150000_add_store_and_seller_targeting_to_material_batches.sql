-- ==============================================================================
-- SAAS DE GESTÃO DE MARKETPLACES E ERP (PADRÃO TINY, BLING & SAP)
-- Migration: 20261207150000_add_store_and_seller_targeting_to_material_batches.sql
-- Módulo: Direcionamento de Compras/Lotes de Insumos (`material_batches`) por
--         Loja(s) (`target_store_keys`) e Vendedor(es) (`target_seller_ids`)
--         com Consumo PEPS (FIFO) Escopado e Realocação Automática de Vendedor.
--
-- GARANTIA DE ZERO REGRESSÃO:
--   1. 100% aditiva e idempotente (`ADD COLUMN IF NOT EXISTS` com default `'{}'`).
--   2. Todos os lotes já existentes permanecem com arrays vazios (`'{}'`), o que
--      significa "Uso Geral" (disponíveis para todas as lojas e todos os vendedores).
--   3. Ordem de prioridade PEPS entre lotes ativos elegíveis para a venda:
--        Especificidade 3: Loja específica + Vendedor específico
--        Especificidade 2: Vendedor específico (qualquer loja)
--        Especificidade 1: Loja específica (qualquer vendedor)
--        Especificidade 0: Uso Geral (todas as lojas e vendedores)
--        Desempate dentro do mesmo nível: `data_compra ASC, created_at ASC` (PEPS estrito).
--   4. Isolamento absoluto: um lote direcionado a outra Loja ou a outro Vendedor
--      (ou quando a venda ainda não tem vendedor atribuído) NUNCA é consumido indevidamente.
--   5. Realocação automática: ao atribuir ou alterar `assigned_seller_id` na Gestão
--      Diária (`ml_sales_orders` ou `shopee_sales_orders`), o trigger estorna o consumo
--      anterior (`reversal_type = 'scope_reallocation'`), consome do lote PEPS do novo
--      vendedor/loja e atualiza os custos congelados da venda.
-- ==============================================================================

-- 1. Novas colunas de direcionamento multi-loja e multi-vendedor em `material_batches`
ALTER TABLE public.material_batches
    ADD COLUMN IF NOT EXISTS target_store_keys TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
    ADD COLUMN IF NOT EXISTS target_seller_ids UUID[] NOT NULL DEFAULT '{}'::UUID[];

CREATE INDEX IF NOT EXISTS idx_material_batches_target_stores
    ON public.material_batches USING GIN (target_store_keys);

CREATE INDEX IF NOT EXISTS idx_material_batches_target_sellers
    ON public.material_batches USING GIN (target_seller_ids);

COMMENT ON COLUMN public.material_batches.target_store_keys IS
    'Lista de store_keys canônicas (ex: mercadolivre:3398590895, shopee:12345) atendidas por este lote. Array vazio {} = Todas as Lojas (Uso Geral).';

COMMENT ON COLUMN public.material_batches.target_seller_ids IS
    'Lista de IDs de vendedores (public.sellers.id) atendidos por este lote. Array vazio {} = Todos os Vendedores (Uso Geral).';

-- 2. Amplia `reversal_type` em `sale_material_consumptions` para suportar `'scope_reallocation'`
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
          AND rel.relname = 'sale_material_consumptions'
          AND con.contype = 'c'
          AND pg_get_constraintdef(con.oid) ILIKE '%reversal_type%'
    LOOP
        EXECUTE format('ALTER TABLE public.sale_material_consumptions DROP CONSTRAINT IF EXISTS %I', r.conname);
    END LOOP;
END $$;

ALTER TABLE public.sale_material_consumptions
    ADD CONSTRAINT chk_sale_material_consumptions_reversal_type_v2
        CHECK (
            reversal_type IS NULL
            OR reversal_type IN ('auto_pre_shipment', 'manual_restock', 'scope_reallocation')
        );

-- 3. Remove assinatura antiga de 15 parâmetros de `fn_process_sale_bom_fifo` para evitar
--    ambiguidade de sobrecarga, substituindo pela assinatura retrocompatível com defaults.
DROP FUNCTION IF EXISTS public.fn_process_sale_bom_fifo(
    UUID, UUID, TEXT, UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN
);

DROP FUNCTION IF EXISTS public.fn_process_sale_bom_fifo(
    UUID, UUID, TEXT, UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN, TEXT, UUID, BOOLEAN
);

-- ==============================================================================
-- 4. MOTOR TRANSACIONAL PEPS (FIFO) ESCOPADO POR LOJA & VENDEDOR + REALOCAÇÃO
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.fn_process_sale_bom_fifo(
    p_organization_id UUID,
    p_user_id UUID,
    p_platform TEXT,
    p_order_table_id UUID,
    p_external_order_id TEXT,
    p_order_code_display TEXT,
    p_order_date TIMESTAMPTZ,
    p_status TEXT,
    p_shipped_at TIMESTAMPTZ,
    p_external_listing_id TEXT,
    p_variation_id TEXT,
    p_sku TEXT,
    p_quantity INTEGER,
    p_costs_manually_edited BOOLEAN DEFAULT false,
    p_force_retroactive BOOLEAN DEFAULT false,
    p_store_key TEXT DEFAULT NULL,
    p_assigned_seller_id UUID DEFAULT NULL,
    p_reallocate_on_scope_change BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_clean_ext_order TEXT := TRIM(COALESCE(p_external_order_id, ''));
    v_clean_listing TEXT := UPPER(TRIM(COALESCE(p_external_listing_id, '')));
    v_clean_variation TEXT := TRIM(COALESCE(p_variation_id, ''));
    v_clean_sku TEXT := UPPER(TRIM(COALESCE(p_sku, '')));
    v_qty INTEGER := GREATEST(COALESCE(p_quantity, 1), 1);

    v_clean_store_key TEXT := TRIM(COALESCE(p_store_key, ''));
    v_effective_seller_id UUID := p_assigned_seller_id;
    v_ord_seller_code TEXT;
    v_ord_store_name TEXT;
    v_ord_assigned_seller UUID;
    v_had_prior_consumption BOOLEAN := false;
    v_has_seller_restricted_stock BOOLEAN := false;

    v_recipe RECORD;
    v_item RECORD;
    v_batch RECORD;
    v_cons RECORD;

    v_needed NUMERIC(18, 4);
    v_remaining NUMERIC(18, 4);
    v_take NUMERIC(18, 4);
    v_next_balance NUMERIC(18, 4);
    v_line_cost NUMERIC(12, 2);
    v_fallback_unit_cost NUMERIC(18, 10);

    v_cost_material NUMERIC(12, 2) := 0.00;
    v_cost_packaging NUMERIC(12, 2) := 0.00;
    v_cost_accessories NUMERIC(12, 2) := 0.00;
    v_cost_printing NUMERIC(12, 2) := 0.00;
    v_lines_created INTEGER := 0;
    v_reversed_count INTEGER := 0;
    v_reallocated_reversed INTEGER := 0;
    v_lot_summary JSONB := '[]'::jsonb;
    v_touched_batches UUID[] := ARRAY[]::UUID[];
    v_reversed_batches UUID[] := ARRAY[]::UUID[];
BEGIN
    IF v_clean_ext_order = '' OR p_platform NOT IN ('mercadolivre', 'shopee') THEN
        RETURN jsonb_build_object('action', 'invalid_args');
    END IF;

    -- 1. Lock transacional exclusivo por pedido para impedir condição de corrida
    PERFORM pg_advisory_xact_lock(hashtext('erp_bom_fifo:' || p_platform || ':' || v_clean_ext_order));

    -- 2. Resolução canônica de `store_key` e `assigned_seller_id` caso omitidos ou legados
    IF p_order_table_id IS NOT NULL AND (v_clean_store_key = '' OR p_store_key IS NULL) THEN
        IF p_platform = 'mercadolivre' THEN
            SELECT
                TRIM(COALESCE(o.ml_seller_id, '')),
                TRIM(COALESCE(o.store_name, '')),
                o.assigned_seller_id
            INTO v_ord_seller_code, v_ord_store_name, v_ord_assigned_seller
            FROM public.ml_sales_orders o
            WHERE o.id = p_order_table_id;

            IF v_clean_store_key = '' THEN
                IF COALESCE(v_ord_seller_code, '') <> '' THEN
                    v_clean_store_key := 'mercadolivre:' || v_ord_seller_code;
                ELSIF COALESCE(v_ord_store_name, '') <> '' THEN
                    SELECT 'mercadolivre:' || TRIM(mi.seller_id)
                    INTO v_clean_store_key
                    FROM public.marketplace_integrations mi
                    WHERE mi.platform = 'mercadolivre'
                      AND LOWER(TRIM(mi.account_name)) = LOWER(v_ord_store_name)
                      AND (
                          (p_organization_id IS NOT NULL AND mi.organization_id = p_organization_id)
                          OR (p_organization_id IS NULL AND mi.user_id = p_user_id)
                      )
                    LIMIT 1;
                    v_clean_store_key := COALESCE(v_clean_store_key, '');
                END IF;
            END IF;

            IF p_store_key IS NULL AND v_effective_seller_id IS NULL THEN
                v_effective_seller_id := v_ord_assigned_seller;
            END IF;
        ELSIF p_platform = 'shopee' THEN
            SELECT
                TRIM(COALESCE(s.shop_id, '')),
                TRIM(COALESCE(s.store_name, '')),
                s.assigned_seller_id
            INTO v_ord_seller_code, v_ord_store_name, v_ord_assigned_seller
            FROM public.shopee_sales_orders s
            WHERE s.id = p_order_table_id;

            IF v_clean_store_key = '' AND COALESCE(v_ord_seller_code, '') <> '' THEN
                v_clean_store_key := 'shopee:' || v_ord_seller_code;
            END IF;

            IF p_store_key IS NULL AND v_effective_seller_id IS NULL THEN
                v_effective_seller_id := v_ord_assigned_seller;
            END IF;
        END IF;
    END IF;

    -- ==========================================================================
    -- CASO A: PEDIDO CANCELADO OU DEVOLVIDO
    --   * Antes do envio (`p_shipped_at IS NULL`) -> estorna 100% do saldo ao lote original.
    --   * Após o envio (`p_shipped_at IS NOT NULL`) -> mantém baixa física (perda operacional).
    -- ==========================================================================
    IF p_status IN ('cancelled', 'returned') THEN
        IF p_shipped_at IS NOT NULL THEN
            RETURN jsonb_build_object(
                'action', 'kept_post_shipment_loss',
                'external_order_id', v_clean_ext_order
            );
        END IF;

        FOR v_cons IN
            SELECT *
            FROM public.sale_material_consumptions c
            WHERE c.platform = p_platform
              AND c.external_order_id = v_clean_ext_order
              AND c.status = 'consumed'
              AND (
                  (p_organization_id IS NOT NULL AND c.organization_id = p_organization_id)
                  OR (p_organization_id IS NULL AND c.organization_id IS NULL AND c.user_id = p_user_id)
              )
            FOR UPDATE
        LOOP
            IF v_cons.batch_id IS NOT NULL THEN
                UPDATE public.material_batches b
                SET
                    quantidade_atual = b.quantidade_atual + v_cons.quantidade_consumida,
                    custo_consumido_acumulado = GREATEST(0.00, b.custo_consumido_acumulado - v_cons.custo_total_aplicado),
                    pedidos_atendidos_count = CASE
                        WHEN v_cons.batch_id = ANY(v_reversed_batches) THEN b.pedidos_atendidos_count
                        ELSE GREATEST(0, b.pedidos_atendidos_count - 1)
                    END,
                    status = CASE
                        WHEN b.status = 'esgotado' AND (b.quantidade_atual + v_cons.quantidade_consumida) > 0 THEN 'ativo'
                        ELSE b.status
                    END,
                    esgotado_em = CASE
                        WHEN (b.quantidade_atual + v_cons.quantidade_consumida) > 0 THEN NULL
                        ELSE b.esgotado_em
                    END
                WHERE b.id = v_cons.batch_id;

                IF NOT (v_cons.batch_id = ANY(v_reversed_batches)) THEN
                    v_reversed_batches := array_append(v_reversed_batches, v_cons.batch_id);
                END IF;
            END IF;

            UPDATE public.sale_material_consumptions
            SET
                status = 'reversed',
                reversed_at = timezone('utc'::text, now()),
                reversal_type = 'auto_pre_shipment',
                reversal_reason = 'Estorno automático: venda cancelada/devolvida antes do envio'
            WHERE id = v_cons.id;

            PERFORM public.fn_refresh_raw_material_summary(v_cons.raw_material_id);
            v_reversed_count := v_reversed_count + 1;
        END LOOP;

        RETURN jsonb_build_object(
            'action', CASE WHEN v_reversed_count > 0 THEN 'reversed_pre_shipment' ELSE 'noop_cancelled' END,
            'reversed_lines', v_reversed_count
        );
    END IF;

    -- Apenas pedidos válidos ('paid', 'shipped', 'delivered') consomem estoque
    IF p_status NOT IN ('paid', 'shipped', 'delivered') THEN
        RETURN jsonb_build_object('action', 'ignored_status', 'status', p_status);
    END IF;

    -- ==========================================================================
    -- CASO B: VERIFICAÇÃO O(1) DE IDEMPOTÊNCIA OU REALOCAÇÃO DE ESCOPO (VENDEDOR/LOJA)
    -- ==========================================================================
    IF EXISTS (
        SELECT 1
        FROM public.sale_material_consumptions c
        WHERE c.platform = p_platform
          AND c.external_order_id = v_clean_ext_order
          AND c.status = 'consumed'
          AND (
              (p_organization_id IS NOT NULL AND c.organization_id = p_organization_id)
              OR (p_organization_id IS NULL AND c.organization_id IS NULL AND c.user_id = p_user_id)
          )
    ) THEN
        IF NOT COALESCE(p_reallocate_on_scope_change, false) THEN
            RETURN jsonb_build_object('action', 'already_consumed', 'external_order_id', v_clean_ext_order);
        END IF;

        -- Realocação automática solicitada (ex: vendedor atribuído/alterado na Gestão Diária):
        -- Estorna as linhas atuais de volta aos lotes originais antes de recalcular a fila PEPS escopada.
        v_had_prior_consumption := true;

        FOR v_cons IN
            SELECT *
            FROM public.sale_material_consumptions c
            WHERE c.platform = p_platform
              AND c.external_order_id = v_clean_ext_order
              AND c.status = 'consumed'
              AND (
                  (p_organization_id IS NOT NULL AND c.organization_id = p_organization_id)
                  OR (p_organization_id IS NULL AND c.organization_id IS NULL AND c.user_id = p_user_id)
              )
            FOR UPDATE
        LOOP
            IF v_cons.batch_id IS NOT NULL THEN
                UPDATE public.material_batches b
                SET
                    quantidade_atual = b.quantidade_atual + v_cons.quantidade_consumida,
                    custo_consumido_acumulado = GREATEST(0.00, b.custo_consumido_acumulado - v_cons.custo_total_aplicado),
                    pedidos_atendidos_count = CASE
                        WHEN v_cons.batch_id = ANY(v_reversed_batches) THEN b.pedidos_atendidos_count
                        ELSE GREATEST(0, b.pedidos_atendidos_count - 1)
                    END,
                    status = CASE
                        WHEN b.status = 'esgotado' AND (b.quantidade_atual + v_cons.quantidade_consumida) > 0 THEN 'ativo'
                        ELSE b.status
                    END,
                    esgotado_em = CASE
                        WHEN (b.quantidade_atual + v_cons.quantidade_consumida) > 0 THEN NULL
                        ELSE b.esgotado_em
                    END
                WHERE b.id = v_cons.batch_id;

                IF NOT (v_cons.batch_id = ANY(v_reversed_batches)) THEN
                    v_reversed_batches := array_append(v_reversed_batches, v_cons.batch_id);
                END IF;
            END IF;

            UPDATE public.sale_material_consumptions
            SET
                status = 'reversed',
                reversed_at = timezone('utc'::text, now()),
                reversal_type = 'scope_reallocation',
                reversal_reason = 'Realocação automática PEPS por atribuição/alteração de vendedor ou loja'
            WHERE id = v_cons.id;

            PERFORM public.fn_refresh_raw_material_summary(v_cons.raw_material_id);
            v_reallocated_reversed := v_reallocated_reversed + 1;
        END LOOP;
    END IF;

    -- ==========================================================================
    -- CASO C: BUSCA DA FICHA TÉCNICA (BOM) MAIS ESPECÍFICA
    -- ==========================================================================
    SELECT r.*
    INTO v_recipe
    FROM public.product_recipes r
    WHERE r.ativo = true
      AND (
          (p_organization_id IS NOT NULL AND r.organization_id = p_organization_id)
          OR (p_organization_id IS NULL AND r.organization_id IS NULL AND r.user_id = p_user_id)
      )
      AND (
          (
              v_clean_listing <> ''
              AND r.platform = p_platform
              AND UPPER(TRIM(COALESCE(r.external_listing_id, ''))) = v_clean_listing
              AND (r.variation_id = v_clean_variation OR r.variation_id = '')
          )
          OR (
              v_clean_sku <> ''
              AND r.platform IN (p_platform, 'universal')
              AND UPPER(TRIM(COALESCE(r.sku, ''))) = v_clean_sku
          )
      )
    ORDER BY
        CASE
            WHEN v_clean_listing <> ''
                 AND r.platform = p_platform
                 AND UPPER(TRIM(COALESCE(r.external_listing_id, ''))) = v_clean_listing
                 AND v_clean_variation <> ''
                 AND r.variation_id = v_clean_variation THEN 1
            WHEN v_clean_listing <> ''
                 AND r.platform = p_platform
                 AND UPPER(TRIM(COALESCE(r.external_listing_id, ''))) = v_clean_listing
                 AND r.variation_id = '' THEN 2
            WHEN v_clean_sku <> ''
                 AND r.platform = p_platform
                 AND UPPER(TRIM(COALESCE(r.sku, ''))) = v_clean_sku THEN 3
            ELSE 4
        END ASC,
        r.updated_at DESC
    LIMIT 1;

    IF v_recipe.id IS NULL THEN
        RETURN jsonb_build_object('action', 'no_recipe');
    END IF;

    -- Proteção contra baixa retroativa de vendas antigas anteriores à ativação da receita
    -- (exceto quando o pedido já tinha consumo anterior sendo realocado ou `p_force_retroactive = true`)
    IF NOT p_force_retroactive AND NOT v_had_prior_consumption AND p_order_date < v_recipe.activated_at THEN
        RETURN jsonb_build_object(
            'action', 'skipped_retroactive',
            'order_date', p_order_date,
            'activated_at', v_recipe.activated_at
        );
    END IF;

    -- ==========================================================================
    -- CASO D: RATEIO PEPS (FIFO) ESCOPADO POR LOJA & VENDEDOR
    --   Prioridade estrita entre lotes elegíveis:
    --     1º Lote direcionado à Loja + Vendedor da venda (score 3)
    --     2º Lote direcionado ao Vendedor da venda em todas as lojas (score 2)
    --     3º Lote direcionado à Loja da venda p/ todos os vendedores (score 1)
    --     4º Lote de Uso Geral sem restrição de loja/vendedor (score 0)
    --     Dentro do mesmo score: `data_compra ASC, created_at ASC` (PEPS).
    -- ==========================================================================
    FOR v_item IN
        SELECT
            ri.id AS recipe_item_id,
            ri.raw_material_id,
            ri.quantidade_base,
            rm.nome AS insumo_nome,
            rm.unidade_base,
            rm.cost_bucket,
            rm.custo_unitario_vigente
        FROM public.product_recipe_items ri
        JOIN public.raw_materials rm ON rm.id = ri.raw_material_id
        WHERE ri.recipe_id = v_recipe.id
          AND rm.ativo = true
        ORDER BY ri.ordem ASC, ri.created_at ASC
    LOOP
        v_needed := ROUND(v_item.quantidade_base * v_qty, 4);
        v_remaining := v_needed;
        v_fallback_unit_cost := COALESCE(v_item.custo_unitario_vigente, 0.0000000000);

        IF v_remaining <= 0 THEN
            CONTINUE;
        END IF;

        FOR v_batch IN
            SELECT *
            FROM public.material_batches b
            WHERE b.raw_material_id = v_item.raw_material_id
              AND b.status = 'ativo'
              AND b.quantidade_atual > 0
              AND (
                  cardinality(b.target_store_keys) = 0
                  OR (v_clean_store_key <> '' AND v_clean_store_key = ANY(b.target_store_keys))
              )
              AND (
                  cardinality(b.target_seller_ids) = 0
                  OR (v_effective_seller_id IS NOT NULL AND v_effective_seller_id = ANY(b.target_seller_ids))
              )
            ORDER BY
                (
                    CASE WHEN cardinality(b.target_store_keys) > 0 THEN 1 ELSE 0 END
                    + CASE WHEN cardinality(b.target_seller_ids) > 0 THEN 2 ELSE 0 END
                ) DESC,
                b.data_compra ASC,
                b.created_at ASC
            FOR UPDATE
        LOOP
            EXIT WHEN v_remaining <= 0.0001;

            v_take := LEAST(v_batch.quantidade_atual, v_remaining);
            v_next_balance := ROUND(GREATEST(0.0000, v_batch.quantidade_atual - v_take), 4);
            v_line_cost := ROUND(v_take * v_batch.custo_unitario_calculado, 2);
            v_fallback_unit_cost := v_batch.custo_unitario_calculado;

            UPDATE public.material_batches
            SET
                quantidade_atual = CASE WHEN v_next_balance <= 0.0001 THEN 0.0000 ELSE v_next_balance END,
                status = CASE WHEN v_next_balance <= 0.0001 THEN 'esgotado' ELSE 'ativo' END,
                esgotado_em = CASE WHEN v_next_balance <= 0.0001 THEN timezone('utc'::text, now()) ELSE NULL END,
                custo_consumido_acumulado = custo_consumido_acumulado + v_line_cost,
                pedidos_atendidos_count = CASE
                    WHEN v_batch.id = ANY(v_touched_batches) THEN pedidos_atendidos_count
                    ELSE pedidos_atendidos_count + 1
                END
            WHERE id = v_batch.id;

            IF NOT (v_batch.id = ANY(v_touched_batches)) THEN
                v_touched_batches := array_append(v_touched_batches, v_batch.id);
            END IF;

            INSERT INTO public.sale_material_consumptions (
                organization_id,
                user_id,
                platform,
                order_table_id,
                external_order_id,
                order_code_display,
                order_date,
                external_listing_id,
                sku,
                sale_quantity,
                recipe_id,
                recipe_item_id,
                raw_material_id,
                batch_id,
                is_deficit,
                codigo_lote_snapshot,
                fornecedor_snapshot,
                insumo_nome_snapshot,
                unidade_base_snapshot,
                cost_bucket,
                quantidade_consumida,
                custo_unitario_aplicado,
                custo_total_aplicado,
                status
            ) VALUES (
                p_organization_id,
                p_user_id,
                p_platform,
                p_order_table_id,
                v_clean_ext_order,
                COALESCE(NULLIF(TRIM(p_order_code_display), ''), v_clean_ext_order),
                p_order_date,
                COALESCE(NULLIF(v_clean_listing, ''), v_clean_sku, 'SEM-ANUNCIO'),
                NULLIF(v_clean_sku, ''),
                v_qty,
                v_recipe.id,
                v_item.recipe_item_id,
                v_item.raw_material_id,
                v_batch.id,
                false,
                v_batch.codigo_lote,
                v_batch.fornecedor,
                v_item.insumo_nome,
                v_item.unidade_base,
                v_item.cost_bucket,
                v_take,
                v_batch.custo_unitario_calculado,
                v_line_cost,
                'consumed'
            );

            IF v_item.cost_bucket = 'packaging' THEN
                v_cost_packaging := v_cost_packaging + v_line_cost;
            ELSIF v_item.cost_bucket = 'accessories_kit' THEN
                v_cost_accessories := v_cost_accessories + v_line_cost;
            ELSIF v_item.cost_bucket = 'printing' THEN
                v_cost_printing := v_cost_printing + v_line_cost;
            ELSE
                v_cost_material := v_cost_material + v_line_cost;
            END IF;

            v_lot_summary := v_lot_summary || jsonb_build_array(
                jsonb_build_object(
                    'lot_id', v_batch.id,
                    'lot_code', v_batch.codigo_lote,
                    'material_id', v_item.raw_material_id,
                    'material_name', v_item.insumo_nome,
                    'unit', v_item.unidade_base,
                    'qty', v_take,
                    'total_cost', v_line_cost
                )
            );

            v_lines_created := v_lines_created + 1;
            v_remaining := ROUND(v_remaining - v_take, 4);
        END LOOP;

        -- Ruptura ou aguardando definição de vendedor quando só existem lotes restritos a vendedores
        IF v_remaining > 0.0001 THEN
            SELECT b.custo_unitario_calculado
            INTO v_fallback_unit_cost
            FROM public.material_batches b
            WHERE b.raw_material_id = v_item.raw_material_id
              AND b.status <> 'arquivado'
              AND (
                  cardinality(b.target_store_keys) = 0
                  OR (v_clean_store_key <> '' AND v_clean_store_key = ANY(b.target_store_keys))
              )
              AND (
                  cardinality(b.target_seller_ids) = 0
                  OR (v_effective_seller_id IS NOT NULL AND v_effective_seller_id = ANY(b.target_seller_ids))
              )
            ORDER BY b.data_compra DESC, b.created_at DESC
            LIMIT 1;

            IF COALESCE(v_fallback_unit_cost, 0) <= 0 THEN
                v_fallback_unit_cost := COALESCE(v_item.custo_unitario_vigente, 0.0000000000);
            END IF;
            IF COALESCE(v_fallback_unit_cost, 0) <= 0 THEN
                SELECT b.custo_unitario_calculado
                INTO v_fallback_unit_cost
                FROM public.material_batches b
                WHERE b.raw_material_id = v_item.raw_material_id
                ORDER BY b.data_compra DESC, b.created_at DESC
                LIMIT 1;
            END IF;

            v_fallback_unit_cost := COALESCE(v_fallback_unit_cost, 0.0000000000);
            v_line_cost := ROUND(v_remaining * v_fallback_unit_cost, 2);

            v_has_seller_restricted_stock := (
                v_effective_seller_id IS NULL
                AND EXISTS (
                    SELECT 1
                    FROM public.material_batches b2
                    WHERE b2.raw_material_id = v_item.raw_material_id
                      AND b2.status = 'ativo'
                      AND b2.quantidade_atual > 0
                      AND cardinality(b2.target_seller_ids) > 0
                      AND (
                          cardinality(b2.target_store_keys) = 0
                          OR (v_clean_store_key <> '' AND v_clean_store_key = ANY(b2.target_store_keys))
                      )
                )
            );

            INSERT INTO public.sale_material_consumptions (
                organization_id,
                user_id,
                platform,
                order_table_id,
                external_order_id,
                order_code_display,
                order_date,
                external_listing_id,
                sku,
                sale_quantity,
                recipe_id,
                recipe_item_id,
                raw_material_id,
                batch_id,
                is_deficit,
                codigo_lote_snapshot,
                fornecedor_snapshot,
                insumo_nome_snapshot,
                unidade_base_snapshot,
                cost_bucket,
                quantidade_consumida,
                custo_unitario_aplicado,
                custo_total_aplicado,
                status
            ) VALUES (
                p_organization_id,
                p_user_id,
                p_platform,
                p_order_table_id,
                v_clean_ext_order,
                COALESCE(NULLIF(TRIM(p_order_code_display), ''), v_clean_ext_order),
                p_order_date,
                COALESCE(NULLIF(v_clean_listing, ''), v_clean_sku, 'SEM-ANUNCIO'),
                NULLIF(v_clean_sku, ''),
                v_qty,
                v_recipe.id,
                v_item.recipe_item_id,
                v_item.raw_material_id,
                NULL,
                true,
                CASE
                    WHEN v_has_seller_restricted_stock THEN 'AGUARDANDO-VENDEDOR'
                    ELSE 'RUPTURA-SEM-LOTE'
                END,
                NULL,
                v_item.insumo_nome,
                v_item.unidade_base,
                v_item.cost_bucket,
                v_remaining,
                v_fallback_unit_cost,
                v_line_cost,
                'consumed'
            );

            IF v_item.cost_bucket = 'packaging' THEN
                v_cost_packaging := v_cost_packaging + v_line_cost;
            ELSIF v_item.cost_bucket = 'accessories_kit' THEN
                v_cost_accessories := v_cost_accessories + v_line_cost;
            ELSIF v_item.cost_bucket = 'printing' THEN
                v_cost_printing := v_cost_printing + v_line_cost;
            ELSE
                v_cost_material := v_cost_material + v_line_cost;
            END IF;

            v_lines_created := v_lines_created + 1;
        END IF;

        PERFORM public.fn_refresh_raw_material_summary(v_item.raw_material_id);
    END LOOP;

    -- ==========================================================================
    -- CASO E: ATUALIZA E CONGELA O CUSTO REAL PEPS NA VENDA
    -- ==========================================================================
    IF v_lines_created > 0 AND NOT COALESCE(p_costs_manually_edited, false) AND p_order_table_id IS NOT NULL THEN
        IF p_platform = 'mercadolivre' THEN
            UPDATE public.ml_sales_orders
            SET
                cost_material = ROUND(v_cost_material, 2),
                cost_packaging = ROUND(v_cost_packaging, 2),
                cost_accessories_kit = ROUND(v_cost_accessories, 2),
                cost_printing = CASE
                    WHEN v_cost_printing > 0 OR v_reallocated_reversed > 0 THEN ROUND(v_cost_printing, 2)
                    ELSE cost_printing
                END,
                cost_snapshot_locked = true,
                cost_snapshot_locked_at = timezone('utc'::text, now()),
                cost_snapshot_source = 'bom_fifo_pg',
                cost_lot_summary = v_lot_summary
            WHERE id = p_order_table_id;
        ELSIF p_platform = 'shopee' THEN
            UPDATE public.shopee_sales_orders
            SET
                cost_material = ROUND(v_cost_material, 2),
                cost_packaging = ROUND(v_cost_packaging, 2),
                cost_accessories_kit = ROUND(v_cost_accessories, 2),
                cost_printing = CASE
                    WHEN v_cost_printing > 0 OR v_reallocated_reversed > 0 THEN ROUND(v_cost_printing, 2)
                    ELSE cost_printing
                END,
                cost_snapshot_locked = true,
                cost_snapshot_locked_at = timezone('utc'::text, now()),
                cost_snapshot_source = 'bom_fifo_pg',
                cost_lot_summary = v_lot_summary
            WHERE id = p_order_table_id;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'action', CASE WHEN v_reallocated_reversed > 0 THEN 'reallocated' ELSE 'consumed' END,
        'lines_created', v_lines_created,
        'reallocated_reversed_lines', v_reallocated_reversed,
        'store_key', v_clean_store_key,
        'assigned_seller_id', v_effective_seller_id,
        'cost_material', ROUND(v_cost_material, 2),
        'cost_packaging', ROUND(v_cost_packaging, 2),
        'cost_accessories_kit', ROUND(v_cost_accessories, 2),
        'cost_printing', ROUND(v_cost_printing, 2)
    );
END;
$$;

-- ==============================================================================
-- 5. ATUALIZA TRIGGERS EM `ml_sales_orders` E `shopee_sales_orders`
--    Disparam também ao atribuir ou alterar `assigned_seller_id` na Gestão Diária
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.trg_fn_ml_sales_orders_bom_fifo()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_seller_changed BOOLEAN := false;
    v_store_key TEXT;
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        v_seller_changed := (OLD.assigned_seller_id IS DISTINCT FROM NEW.assigned_seller_id);
        IF OLD.status IS NOT DISTINCT FROM NEW.status
           AND OLD.quantity IS NOT DISTINCT FROM NEW.quantity
           AND NOT v_seller_changed THEN
            RETURN NEW;
        END IF;
    END IF;

    v_store_key := CASE
        WHEN COALESCE(TRIM(NEW.ml_seller_id), '') <> '' THEN 'mercadolivre:' || TRIM(NEW.ml_seller_id)
        ELSE ''
    END;

    PERFORM public.fn_process_sale_bom_fifo(
        NEW.organization_id,
        NEW.user_id,
        'mercadolivre',
        NEW.id,
        NEW.ml_order_id::TEXT,
        NEW.ml_order_id::TEXT,
        NEW.order_date,
        NEW.status,
        NEW.shipped_at,
        NEW.mlb_id,
        '',
        NEW.sku,
        NEW.quantity,
        NEW.costs_manually_edited,
        false,
        v_store_key,
        NEW.assigned_seller_id,
        v_seller_changed
    );

    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_shopee_sales_orders_bom_fifo()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_seller_changed BOOLEAN := false;
    v_store_key TEXT;
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        v_seller_changed := (OLD.assigned_seller_id IS DISTINCT FROM NEW.assigned_seller_id);
        IF OLD.status IS NOT DISTINCT FROM NEW.status
           AND OLD.quantity IS NOT DISTINCT FROM NEW.quantity
           AND NOT v_seller_changed THEN
            RETURN NEW;
        END IF;
    END IF;

    v_store_key := CASE
        WHEN COALESCE(TRIM(NEW.shop_id), '') <> '' THEN 'shopee:' || TRIM(NEW.shop_id)
        ELSE ''
    END;

    PERFORM public.fn_process_sale_bom_fifo(
        NEW.organization_id,
        NEW.user_id,
        'shopee',
        NEW.id,
        NEW.order_line_key,
        NEW.order_sn,
        NEW.order_date,
        NEW.status,
        NEW.shipped_at,
        NEW.item_id,
        COALESCE(NEW.model_id, ''),
        NEW.sku,
        NEW.quantity,
        NEW.costs_manually_edited,
        false,
        v_store_key,
        NEW.assigned_seller_id,
        v_seller_changed
    );

    RETURN NEW;
END;
$$;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'ml_sales_orders'
    ) THEN
        DROP TRIGGER IF EXISTS trg_ml_sales_orders_bom_fifo ON public.ml_sales_orders;
        CREATE TRIGGER trg_ml_sales_orders_bom_fifo
            AFTER INSERT OR UPDATE OF status, quantity, assigned_seller_id
            ON public.ml_sales_orders
            FOR EACH ROW
            EXECUTE FUNCTION public.trg_fn_ml_sales_orders_bom_fifo();
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'shopee_sales_orders'
    ) THEN
        DROP TRIGGER IF EXISTS trg_shopee_sales_orders_bom_fifo ON public.shopee_sales_orders;
        CREATE TRIGGER trg_shopee_sales_orders_bom_fifo
            AFTER INSERT OR UPDATE OF status, quantity, assigned_seller_id
            ON public.shopee_sales_orders
            FOR EACH ROW
            EXECUTE FUNCTION public.trg_fn_shopee_sales_orders_bom_fifo();
    END IF;
END $$;

-- ==============================================================================
-- 6. ATUALIZA RPC DE REPROCESSAMENTO POR PERÍODO (`fn_process_period_sales_bom_fifo`)
--    Passa `store_key` e `assigned_seller_id` de cada venda em ordem cronológica
-- ==============================================================================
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
            o.costs_manually_edited,
            CASE
                WHEN COALESCE(TRIM(o.ml_seller_id), '') <> '' THEN 'mercadolivre:' || TRIM(o.ml_seller_id)
                ELSE ''
            END AS store_key,
            o.assigned_seller_id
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
            s.costs_manually_edited,
            CASE
                WHEN COALESCE(TRIM(s.shop_id), '') <> '' THEN 'shopee:' || TRIM(s.shop_id)
                ELSE ''
            END AS store_key,
            s.assigned_seller_id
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
            true,
            v_ord.store_key,
            v_ord.assigned_seller_id,
            false
        );

        v_action := COALESCE(v_res->>'action', '');
        IF v_action IN ('consumed', 'reallocated') THEN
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

-- ==============================================================================
-- 7. ATUALIZA RPC DE RASTREABILIDADE DO LOTE (`fn_get_material_batch_details`)
--    Inclui `target_store_keys`, `target_seller_ids` e loja/vendedor em cada pedido
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.fn_get_material_batch_details(
    p_batch_id UUID,
    p_organization_id UUID,
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_batch RECORD;
    v_result JSONB;
BEGIN
    SELECT
        b.*,
        rm.nome AS insumo_nome,
        rm.categoria AS insumo_categoria,
        rm.unidade_base AS insumo_unidade_base,
        rm.largura_padrao_cm
    INTO v_batch
    FROM public.material_batches b
    JOIN public.raw_materials rm ON rm.id = b.raw_material_id
    WHERE b.id = p_batch_id
      AND (
          (p_organization_id IS NOT NULL AND b.organization_id = p_organization_id)
          OR (p_organization_id IS NULL AND b.organization_id IS NULL AND b.user_id = p_user_id)
      );

    IF v_batch.id IS NULL THEN
        RETURN NULL;
    END IF;

    WITH batch_consumptions AS (
        SELECT
            c.id,
            c.platform,
            c.order_table_id,
            c.external_order_id,
            c.order_code_display,
            c.order_date,
            c.external_listing_id,
            c.sku,
            c.sale_quantity,
            c.quantidade_consumida,
            c.custo_unitario_aplicado,
            c.custo_total_aplicado,
            c.status,
            c.reversal_type
        FROM public.sale_material_consumptions c
        WHERE c.batch_id = p_batch_id
    ),
    enriched_orders AS (
        SELECT
            bc.*,
            COALESCE(ml.product_title, sh.product_title, bc.external_listing_id) AS product_title,
            COALESCE(ml.status, sh.status, 'paid') AS order_status,
            COALESCE(ml.gross_sale_amount, sh.gross_sale_amount, 0.00) AS gross_sale_amount,
            COALESCE(ml.net_operational_profit, sh.net_operational_profit, 0.00) AS net_operational_profit,
            COALESCE(ml.store_name, sh.store_name) AS order_store_name,
            sel.name AS order_seller_name
        FROM batch_consumptions bc
        LEFT JOIN public.ml_sales_orders ml
            ON bc.platform = 'mercadolivre' AND ml.id = bc.order_table_id
        LEFT JOIN public.shopee_sales_orders sh
            ON bc.platform = 'shopee' AND sh.id = bc.order_table_id
        LEFT JOIN public.sellers sel
            ON sel.id = COALESCE(ml.assigned_seller_id, sh.assigned_seller_id)
    ),
    distinct_valid_orders AS (
        SELECT DISTINCT ON (platform, external_order_id)
            platform,
            external_order_id,
            gross_sale_amount,
            net_operational_profit,
            order_status
        FROM enriched_orders
        WHERE status = 'consumed'
    ),
    agg_metrics AS (
        SELECT
            COUNT(*)::INTEGER AS distinct_orders_count,
            ROUND(COALESCE(SUM(gross_sale_amount) FILTER (WHERE order_status NOT IN ('cancelled', 'returned')), 0), 2) AS gross_revenue_orders,
            ROUND(COALESCE(SUM(net_operational_profit) FILTER (WHERE order_status NOT IN ('cancelled', 'returned')), 0), 2) AS net_profit_orders
        FROM distinct_valid_orders
    ),
    consumed_totals AS (
        SELECT
            ROUND(COALESCE(SUM(quantidade_consumida) FILTER (WHERE status = 'consumed'), 0), 4) AS total_qty_consumed_ledger,
            ROUND(COALESCE(SUM(custo_total_aplicado) FILTER (WHERE status = 'consumed'), 0), 2) AS total_cost_consumed_ledger,
            COUNT(*) FILTER (WHERE status = 'reversed')::INTEGER AS reversed_lines_count
        FROM enriched_orders
    ),
    recent_history AS (
        SELECT
            id,
            platform,
            external_order_id,
            order_code_display,
            order_date,
            external_listing_id,
            sku,
            product_title,
            order_status,
            order_store_name,
            order_seller_name,
            sale_quantity,
            quantidade_consumida,
            custo_total_aplicado,
            gross_sale_amount,
            net_operational_profit,
            status,
            reversal_type
        FROM enriched_orders
        ORDER BY order_date DESC, id DESC
        LIMIT 80
    )
    SELECT jsonb_build_object(
        'batch_id', v_batch.id,
        'codigo_lote', v_batch.codigo_lote,
        'fornecedor', v_batch.fornecedor,
        'data_compra', v_batch.data_compra,
        'custo_total_pago', v_batch.custo_total_pago,
        'quantidade_inicial', v_batch.quantidade_inicial,
        'quantidade_atual', v_batch.quantidade_atual,
        'target_store_keys', COALESCE(to_jsonb(v_batch.target_store_keys), '[]'::jsonb),
        'target_seller_ids', COALESCE(to_jsonb(v_batch.target_seller_ids), '[]'::jsonb),
        'consumed_pct', ROUND(
            GREATEST(0, LEAST(100, ((v_batch.quantidade_inicial - v_batch.quantidade_atual) / NULLIF(v_batch.quantidade_inicial, 0)) * 100.0)),
            2
        ),
        'remaining_pct', ROUND(
            GREATEST(0, LEAST(100, (v_batch.quantidade_atual / NULLIF(v_batch.quantidade_inicial, 0)) * 100.0)),
            2
        ),
        'insumo_nome', v_batch.insumo_nome,
        'insumo_categoria', v_batch.insumo_categoria,
        'unidade_base', v_batch.insumo_unidade_base,
        'largura_cm', COALESCE(v_batch.largura_cm, v_batch.largura_padrao_cm),
        'comprimento_m', v_batch.comprimento_m,
        'status', v_batch.status,
        'orders_served_count', GREATEST(v_batch.pedidos_atendidos_count, (SELECT distinct_orders_count FROM agg_metrics)),
        'accumulated_consumed_cost', GREATEST(v_batch.custo_consumido_acumulado, (SELECT total_cost_consumed_ledger FROM consumed_totals)),
        'orders_gross_revenue', (SELECT gross_revenue_orders FROM agg_metrics),
        'orders_net_profit', (SELECT net_profit_orders FROM agg_metrics),
        'reversed_lines_count', (SELECT reversed_lines_count FROM consumed_totals),
        'history', COALESCE((SELECT jsonb_agg(to_jsonb(recent_history.*)) FROM recent_history), '[]'::jsonb)
    )
    INTO v_result;

    RETURN v_result;
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_process_sale_bom_fifo(
    UUID, UUID, TEXT, UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN, TEXT, UUID, BOOLEAN
) TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.fn_process_period_sales_bom_fifo(UUID, UUID, DATE, DATE)
    TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.fn_get_material_batch_details(UUID, UUID, UUID)
    TO authenticated, service_role;
