-- ==============================================================================
-- SAAS DE GESTÃO DE MARKETPLACES E ERP (PADRÃO TINY, BLING & SAP)
-- Migration: 20261202100000_create_raw_materials_batches_bom_fifo.sql
-- Módulo: Insumos Unificados, Lotes PEPS (FIFO), Ficha Técnica (BOM) e Baixa/Estorno Automático
--
-- GARANTIA DE ZERO REGRESSÃO & OTIMIZAÇÃO FREE TIER (< 500MB):
--   1. 100% ADITIVO: Nenhuma tabela, coluna, rota ou trigger existente é removida ou alterada
--      de forma destrutiva.
--   2. Processamento transacional ACID dentro do PostgreSQL (Triggers + RPCs), eliminando
--      múltiplas chamadas HTTP/N+1 e evitando timeouts Serverless na Vercel.
--   3. Precisão numérica industrial: `NUMERIC(18, 10)` para custo unitário por `mm²`/`g`/`un`/`cm`,
--      zero uso de JSONB volumoso ou logs desnecessários.
--   4. Estorno inteligente (Opção A):
--        - Cancelamento/Devolução ANTES do envio (`shipped_at IS NULL`) -> estorno automático 100% ao lote.
--        - Cancelamento/Devolução APÓS o envio (`shipped_at IS NOT NULL`) -> mantém baixa física (perda)
--          e permite reaproveitamento seletivo via RPC `fn_restock_post_shipment_consumption`.
--   5. Baixa automática somente daqui para frente (`order_date >= recipe.activated_at`) e
--      fallback seguro em ruptura de estoque (`is_deficit = true`) sem travar syncs de vendas.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Garante função utilitária de updated_at
CREATE OR REPLACE FUNCTION public.trigger_set_timestamp()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = timezone('utc'::text, now());
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ==============================================================================
-- 1. TABELA: public.raw_materials (Catálogo Mestre de Insumos)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.raw_materials (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    codigo VARCHAR(48),
    nome TEXT NOT NULL CHECK (char_length(trim(nome)) >= 1),

    -- Categorias principais de operação industrial/expedição
    categoria TEXT NOT NULL
        CHECK (categoria IN ('bobina_area', 'filamento_peso', 'embalagem_unidade')),

    -- Unidade atômica interna para cálculo exato livre de ambiguidade:
    --   'mm2' -> Bobinas / Área (exibido em m² ou cm x m na UI)
    --   'g'   -> Filamentos 3D / Peso (gramas)
    --   'un'  -> Embalagens, Caixas, Espátulas, Kits, Frascos Spray
    --   'cm'  -> Plástico bolha, fitas ou insumos lineares por centímetro
    unidade_base TEXT NOT NULL
        CHECK (unidade_base IN ('mm2', 'g', 'un', 'cm')),

    -- Mapeamento direto para as colunas financeiras de ml_sales_orders / shopee_sales_orders
    cost_bucket TEXT NOT NULL DEFAULT 'material'
        CHECK (cost_bucket IN ('material', 'packaging', 'accessories_kit', 'printing')),

    -- Parâmetros padrão opcionais para pré-preencher a Calculadora de Rendimento na compra de lotes
    largura_padrao_cm NUMERIC(10, 2) CHECK (largura_padrao_cm IS NULL OR largura_padrao_cm > 0),
    comprimento_padrao_m NUMERIC(10, 2) CHECK (comprimento_padrao_m IS NULL OR comprimento_padrao_m > 0),
    peso_padrao_g NUMERIC(12, 2) CHECK (peso_padrao_g IS NULL OR peso_padrao_g > 0),
    perda_padrao_pct NUMERIC(5, 2) NOT NULL DEFAULT 0.00
        CHECK (perda_padrao_pct >= 0 AND perda_padrao_pct < 100),

    -- Controle de Estoque e Custo Vigente (cache O(1) mantido via Trigger)
    estoque_minimo_alerta NUMERIC(18, 4) NOT NULL DEFAULT 0.0000 CHECK (estoque_minimo_alerta >= 0),
    saldo_total_atual NUMERIC(18, 4) NOT NULL DEFAULT 0.0000 CHECK (saldo_total_atual >= 0),
    deficit_pendente NUMERIC(18, 4) NOT NULL DEFAULT 0.0000 CHECK (deficit_pendente >= 0),
    custo_unitario_vigente NUMERIC(18, 10) NOT NULL DEFAULT 0.0000000000 CHECK (custo_unitario_vigente >= 0),

    -- Chave opcional idempotente para importação não-destrutiva de `erp_ppf_rolls`
    legacy_ppf_roll_id UUID UNIQUE,

    notas TEXT,
    ativo BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_raw_materials_org_cat_ativo
    ON public.raw_materials(organization_id, categoria, ativo)
    WHERE organization_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_raw_materials_user_cat_ativo
    ON public.raw_materials(user_id, categoria, ativo)
    WHERE organization_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_raw_materials_low_stock
    ON public.raw_materials(organization_id, user_id)
    WHERE ativo = true AND (saldo_total_atual <= estoque_minimo_alerta OR deficit_pendente > 0);

DROP TRIGGER IF EXISTS trg_raw_materials_updated_at ON public.raw_materials;
CREATE TRIGGER trg_raw_materials_updated_at
    BEFORE UPDATE ON public.raw_materials
    FOR EACH ROW
    EXECUTE FUNCTION public.trigger_set_timestamp();

-- ==============================================================================
-- 2. TABELA: public.material_batches (Lotes de Compra / Fila PEPS - FIFO)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.material_batches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE RESTRICT,
    supplier_id UUID REFERENCES public.erp_suppliers(id) ON DELETE SET NULL,
    fornecedor TEXT,

    codigo_lote VARCHAR(80) NOT NULL CHECK (char_length(trim(codigo_lote)) >= 1),
    nota_fiscal VARCHAR(64),
    data_compra DATE NOT NULL DEFAULT CURRENT_DATE,

    custo_total_pago NUMERIC(12, 2) NOT NULL CHECK (custo_total_pago >= 0),
    quantidade_inicial NUMERIC(18, 4) NOT NULL CHECK (quantidade_inicial > 0),
    quantidade_atual NUMERIC(18, 4) NOT NULL CHECK (quantidade_atual >= 0),

    -- Metadados dimensionais opcionais quando o lote é uma bobina (ex: 152cm x 15m)
    largura_cm NUMERIC(10, 2) CHECK (largura_cm IS NULL OR largura_cm > 0),
    comprimento_m NUMERIC(10, 2) CHECK (comprimento_m IS NULL OR comprimento_m > 0),

    -- Custo unitário exato calculado automaticamente pelo banco (R$/mm², R$/g, R$/un ou R$/cm)
    custo_unitario_calculado NUMERIC(18, 10) GENERATED ALWAYS AS (
        ROUND(custo_total_pago / NULLIF(quantidade_inicial, 0), 10)
    ) STORED,

    pedidos_atendidos_count INTEGER NOT NULL DEFAULT 0 CHECK (pedidos_atendidos_count >= 0),
    custo_consumido_acumulado NUMERIC(12, 2) NOT NULL DEFAULT 0.00 CHECK (custo_consumido_acumulado >= 0),

    status TEXT NOT NULL DEFAULT 'ativo'
        CHECK (status IN ('ativo', 'esgotado', 'arquivado')),
    esgotado_em TIMESTAMPTZ,

    -- Chave opcional idempotente para importação não-destrutiva de `erp_ppf_roll_lots`
    legacy_ppf_lot_id UUID UNIQUE,

    notas TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Índice crítico para varredura PEPS (FIFO) com Row-Level Lock `FOR UPDATE`
CREATE INDEX IF NOT EXISTS idx_material_batches_fifo_queue
    ON public.material_batches(raw_material_id, data_compra ASC, created_at ASC)
    WHERE status = 'ativo' AND quantidade_atual > 0;

CREATE INDEX IF NOT EXISTS idx_material_batches_org_material
    ON public.material_batches(organization_id, raw_material_id, status, data_compra DESC)
    WHERE organization_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_material_batches_user_material
    ON public.material_batches(user_id, raw_material_id, status, data_compra DESC)
    WHERE organization_id IS NULL;

DROP TRIGGER IF EXISTS trg_material_batches_updated_at ON public.material_batches;
CREATE TRIGGER trg_material_batches_updated_at
    BEFORE UPDATE ON public.material_batches
    FOR EACH ROW
    EXECUTE FUNCTION public.trigger_set_timestamp();

-- ==============================================================================
-- 3. TABELAS: public.product_recipes & public.product_recipe_items (Ficha Técnica / BOM)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.product_recipes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    platform TEXT NOT NULL DEFAULT 'mercadolivre'
        CHECK (platform IN ('mercadolivre', 'shopee', 'universal')),
    external_listing_id VARCHAR(64),
    variation_id VARCHAR(64) NOT NULL DEFAULT '',
    sku VARCHAR(80),

    titulo_anuncio_snapshot TEXT,
    preco_venda_referencia NUMERIC(12, 2),
    taxa_liquida_referencia NUMERIC(12, 2),

    ativo BOOLEAN NOT NULL DEFAULT true,
    -- Proteção temporal: somente pedidos com `order_date >= activated_at` sofrem baixa automática
    activated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    notas TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),

    CONSTRAINT chk_product_recipes_target
        CHECK (
            (external_listing_id IS NOT NULL AND char_length(trim(external_listing_id)) >= 1)
            OR (sku IS NOT NULL AND char_length(trim(sku)) >= 1)
        )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_recipes_tenant_listing
    ON public.product_recipes(
        COALESCE(organization_id, '00000000-0000-0000-0000-000000000000'::uuid),
        COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid),
        platform,
        UPPER(TRIM(external_listing_id)),
        variation_id
    )
    WHERE external_listing_id IS NOT NULL AND TRIM(external_listing_id) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_recipes_tenant_sku_only
    ON public.product_recipes(
        COALESCE(organization_id, '00000000-0000-0000-0000-000000000000'::uuid),
        COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid),
        platform,
        UPPER(TRIM(sku))
    )
    WHERE (external_listing_id IS NULL OR TRIM(external_listing_id) = '')
      AND sku IS NOT NULL AND TRIM(sku) <> '';

CREATE INDEX IF NOT EXISTS idx_product_recipes_lookup_listing
    ON public.product_recipes(platform, UPPER(TRIM(external_listing_id)), ativo)
    WHERE external_listing_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_product_recipes_lookup_sku
    ON public.product_recipes(UPPER(TRIM(sku)), ativo)
    WHERE sku IS NOT NULL;

DROP TRIGGER IF EXISTS trg_product_recipes_updated_at ON public.product_recipes;
CREATE TRIGGER trg_product_recipes_updated_at
    BEFORE UPDATE ON public.product_recipes
    FOR EACH ROW
    EXECUTE FUNCTION public.trigger_set_timestamp();

CREATE TABLE IF NOT EXISTS public.product_recipe_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recipe_id UUID NOT NULL REFERENCES public.product_recipes(id) ON DELETE CASCADE,
    raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE RESTRICT,

    -- Modo intuitivo usado na UI para gerar `quantidade_base`
    modo_medida TEXT NOT NULL DEFAULT 'direto'
        CHECK (modo_medida IN ('direto', 'corte_retangular', 'comprimento_linear')),
    largura_cm NUMERIC(10, 2) CHECK (largura_cm IS NULL OR largura_cm > 0),
    comprimento_cm NUMERIC(10, 2) CHECK (comprimento_cm IS NULL OR comprimento_cm > 0),
    multiplicador_pecas NUMERIC(10, 2) NOT NULL DEFAULT 1.00 CHECK (multiplicador_pecas > 0),
    perda_pct NUMERIC(5, 2) NOT NULL DEFAULT 0.00 CHECK (perda_pct >= 0 AND perda_pct < 100),

    -- Quantidade final já convertida para a `unidade_base` do insumo por 1 unidade vendida do anúncio
    quantidade_base NUMERIC(18, 4) NOT NULL CHECK (quantidade_base > 0),
    ordem INTEGER NOT NULL DEFAULT 0,
    notas TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_product_recipe_items_recipe
    ON public.product_recipe_items(recipe_id, ordem ASC);

CREATE INDEX IF NOT EXISTS idx_product_recipe_items_material
    ON public.product_recipe_items(raw_material_id);

-- ==============================================================================
-- 4. TABELA: public.sale_material_consumptions (Ledger Imutável PEPS por Venda)
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.sale_material_consumptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    platform TEXT NOT NULL CHECK (platform IN ('mercadolivre', 'shopee')),
    order_table_id UUID,
    external_order_id VARCHAR(96) NOT NULL,
    order_code_display VARCHAR(64),
    order_date TIMESTAMPTZ NOT NULL,
    external_listing_id VARCHAR(64) NOT NULL,
    sku VARCHAR(80),
    sale_quantity INTEGER NOT NULL DEFAULT 1 CHECK (sale_quantity >= 1),

    recipe_id UUID REFERENCES public.product_recipes(id) ON DELETE SET NULL,
    recipe_item_id UUID REFERENCES public.product_recipe_items(id) ON DELETE SET NULL,
    raw_material_id UUID NOT NULL REFERENCES public.raw_materials(id) ON DELETE RESTRICT,
    batch_id UUID REFERENCES public.material_batches(id) ON DELETE RESTRICT,

    -- `is_deficit = true` indica que os lotes zeraram e este consumo aguarda reposição física
    is_deficit BOOLEAN NOT NULL DEFAULT false,

    -- Snapshots históricos imutáveis (auditoria limpa mesmo se nomes mudarem no futuro)
    codigo_lote_snapshot VARCHAR(80) NOT NULL,
    fornecedor_snapshot TEXT,
    insumo_nome_snapshot TEXT NOT NULL,
    unidade_base_snapshot TEXT NOT NULL,
    cost_bucket TEXT NOT NULL DEFAULT 'material',

    quantidade_consumida NUMERIC(18, 4) NOT NULL CHECK (quantidade_consumida > 0),
    custo_unitario_aplicado NUMERIC(18, 10) NOT NULL CHECK (custo_unitario_aplicado >= 0),
    custo_total_aplicado NUMERIC(12, 2) NOT NULL CHECK (custo_total_aplicado >= 0),

    status TEXT NOT NULL DEFAULT 'consumed'
        CHECK (status IN ('consumed', 'reversed')),
    reversed_at TIMESTAMPTZ,
    reversal_type TEXT
        CHECK (reversal_type IS NULL OR reversal_type IN ('auto_pre_shipment', 'manual_restock')),
    reversal_reason TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- Barreira física de idempotência contra duplicação de baixas para o mesmo pedido/item/lote
CREATE UNIQUE INDEX IF NOT EXISTS uq_sale_material_consumptions_idempotent
    ON public.sale_material_consumptions(
        COALESCE(organization_id, '00000000-0000-0000-0000-000000000000'::uuid),
        COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid),
        platform,
        external_order_id,
        COALESCE(recipe_item_id, '00000000-0000-0000-0000-000000000000'::uuid),
        COALESCE(batch_id, '00000000-0000-0000-0000-000000000000'::uuid)
    )
    WHERE status = 'consumed';

CREATE INDEX IF NOT EXISTS idx_sale_material_consumptions_order_lookup
    ON public.sale_material_consumptions(platform, external_order_id, status);

CREATE INDEX IF NOT EXISTS idx_sale_material_consumptions_org_order
    ON public.sale_material_consumptions(organization_id, platform, external_order_id)
    WHERE organization_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sale_material_consumptions_batch
    ON public.sale_material_consumptions(batch_id, status, order_date DESC)
    WHERE batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_sale_material_consumptions_material_deficit
    ON public.sale_material_consumptions(raw_material_id)
    WHERE is_deficit = true AND status = 'consumed';

-- ==============================================================================
-- 5. FUNÇÃO DE CONSOLIDAÇÃO O(1) DE SALDO & CUSTO VIGENTE DO INSUMO
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.fn_refresh_raw_material_summary(p_raw_material_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_total_balance NUMERIC(18, 4);
    v_fifo_unit_cost NUMERIC(18, 10);
    v_deficit NUMERIC(18, 4);
BEGIN
    IF p_raw_material_id IS NULL THEN
        RETURN;
    END IF;

    SELECT COALESCE(SUM(quantidade_atual), 0.0000)
    INTO v_total_balance
    FROM public.material_batches
    WHERE raw_material_id = p_raw_material_id
      AND status = 'ativo'
      AND quantidade_atual > 0;

    -- Custo vigente = 1º lote ativo na fila PEPS; se esgotado, usa o último lote comprado
    SELECT b.custo_unitario_calculado
    INTO v_fifo_unit_cost
    FROM public.material_batches b
    WHERE b.raw_material_id = p_raw_material_id
      AND b.status = 'ativo'
      AND b.quantidade_atual > 0
    ORDER BY b.data_compra ASC, b.created_at ASC
    LIMIT 1;

    IF v_fifo_unit_cost IS NULL THEN
        SELECT b.custo_unitario_calculado
        INTO v_fifo_unit_cost
        FROM public.material_batches b
        WHERE b.raw_material_id = p_raw_material_id
          AND b.status <> 'arquivado'
        ORDER BY b.data_compra DESC, b.created_at DESC
        LIMIT 1;
    END IF;

    SELECT COALESCE(SUM(quantidade_consumida), 0.0000)
    INTO v_deficit
    FROM public.sale_material_consumptions
    WHERE raw_material_id = p_raw_material_id
      AND is_deficit = true
      AND status = 'consumed';

    UPDATE public.raw_materials
    SET
        saldo_total_atual = GREATEST(COALESCE(v_total_balance, 0.0000), 0.0000),
        deficit_pendente = GREATEST(COALESCE(v_deficit, 0.0000), 0.0000),
        custo_unitario_vigente = COALESCE(v_fifo_unit_cost, custo_unitario_vigente, 0.0000000000),
        updated_at = timezone('utc'::text, now())
    WHERE id = p_raw_material_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_fn_material_batches_sync_summary()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        PERFORM public.fn_refresh_raw_material_summary(OLD.raw_material_id);
        RETURN OLD;
    END IF;

    PERFORM public.fn_refresh_raw_material_summary(NEW.raw_material_id);
    IF TG_OP = 'UPDATE' AND OLD.raw_material_id IS DISTINCT FROM NEW.raw_material_id THEN
        PERFORM public.fn_refresh_raw_material_summary(OLD.raw_material_id);
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_material_batches_sync_summary ON public.material_batches;
CREATE TRIGGER trg_material_batches_sync_summary
    AFTER INSERT OR UPDATE OF quantidade_atual, custo_total_pago, quantidade_inicial, status, data_compra OR DELETE
    ON public.material_batches
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_fn_material_batches_sync_summary();

-- ==============================================================================
-- 6. MOTOR TRANSACIONAL PEPS (FIFO) + ESTORNO INTELIGENTE NO POSTGRESQL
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
    p_force_retroactive BOOLEAN DEFAULT false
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
    v_lot_summary JSONB := '[]'::jsonb;
    v_touched_batches UUID[] := ARRAY[]::UUID[];
BEGIN
    IF v_clean_ext_order = '' OR p_platform NOT IN ('mercadolivre', 'shopee') THEN
        RETURN jsonb_build_object('action', 'invalid_args');
    END IF;

    -- 1. Lock transacional exclusivo por pedido para impedir condição de corrida (webhooks simultâneos)
    PERFORM pg_advisory_xact_lock(hashtext('erp_bom_fifo:' || p_platform || ':' || v_clean_ext_order));

    -- ==========================================================================
    -- CASO A: PEDIDO CANCELADO OU DEVOLVIDO
    -- Regra Opção A:
    --   * Antes do envio (`p_shipped_at IS NULL`) -> estorna 100% do saldo ao lote original.
    --   * Após o envio (`p_shipped_at IS NOT NULL`) -> mantém baixa física (perda operacional)
    --     e deixa disponível para reaproveitamento manual seletivo no detalhe da venda.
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
                    pedidos_atendidos_count = GREATEST(0, b.pedidos_atendidos_count - 1),
                    status = CASE
                        WHEN b.status = 'esgotado' AND (b.quantidade_atual + v_cons.quantidade_consumida) > 0 THEN 'ativo'
                        ELSE b.status
                    END,
                    esgotado_em = CASE
                        WHEN (b.quantidade_atual + v_cons.quantidade_consumida) > 0 THEN NULL
                        ELSE b.esgotado_em
                    END
                WHERE b.id = v_cons.batch_id;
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
    -- CASO B: VERIFICAÇÃO O(1) DE IDEMPOTÊNCIA (NUNCA DUPLICA BAIXA)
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
        RETURN jsonb_build_object('action', 'already_consumed', 'external_order_id', v_clean_ext_order);
    END IF;

    -- ==========================================================================
    -- CASO C: BUSCA DA FICHA TÉCNICA (BOM) MAIS ESPECÍFICA
    --   1º Anúncio + Variação exata
    --   2º Anúncio geral (variation_id = '')
    --   3º SKU na plataforma ou universal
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
    IF NOT p_force_retroactive AND p_order_date < v_recipe.activated_at THEN
        RETURN jsonb_build_object(
            'action', 'skipped_retroactive',
            'order_date', p_order_date,
            'activated_at', v_recipe.activated_at
        );
    END IF;

    -- ==========================================================================
    -- CASO D: RATEIO PEPS (FIFO) POR CADA INSUMO DA FICHA TÉCNICA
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

        -- Consome lotes em ordem estrita de antiguidade (PEPS) com bloqueio de linha `FOR UPDATE`
        FOR v_batch IN
            SELECT *
            FROM public.material_batches b
            WHERE b.raw_material_id = v_item.raw_material_id
              AND b.status = 'ativo'
              AND b.quantidade_atual > 0
            ORDER BY b.data_compra ASC, b.created_at ASC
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

        -- Ruptura de madrugada: registra excedente no último custo conhecido sem abortar sync!
        IF v_remaining > 0.0001 THEN
            IF v_fallback_unit_cost <= 0 THEN
                SELECT b.custo_unitario_calculado
                INTO v_fallback_unit_cost
                FROM public.material_batches b
                WHERE b.raw_material_id = v_item.raw_material_id
                ORDER BY b.data_compra DESC, b.created_at DESC
                LIMIT 1;
            END IF;
            v_fallback_unit_cost := COALESCE(v_fallback_unit_cost, 0.0000000000);
            v_line_cost := ROUND(v_remaining * v_fallback_unit_cost, 2);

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
                'RUPTURA-SEM-LOTE',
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
    -- CASO E: CONGELA O CUSTO REAL PEPS NA VENDA (ALIMENTA DASHBOARD GERAL AUTOMATICAMENTE)
    -- ==========================================================================
    IF v_lines_created > 0 AND NOT COALESCE(p_costs_manually_edited, false) AND p_order_table_id IS NOT NULL THEN
        IF p_platform = 'mercadolivre' THEN
            UPDATE public.ml_sales_orders
            SET
                cost_material = ROUND(v_cost_material, 2),
                cost_packaging = ROUND(v_cost_packaging, 2),
                cost_accessories_kit = ROUND(v_cost_accessories, 2),
                cost_printing = CASE WHEN v_cost_printing > 0 THEN ROUND(v_cost_printing, 2) ELSE cost_printing END,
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
                cost_printing = CASE WHEN v_cost_printing > 0 THEN ROUND(v_cost_printing, 2) ELSE cost_printing END,
                cost_snapshot_locked = true,
                cost_snapshot_locked_at = timezone('utc'::text, now()),
                cost_snapshot_source = 'bom_fifo_pg',
                cost_lot_summary = v_lot_summary
            WHERE id = p_order_table_id;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'action', 'consumed',
        'lines_created', v_lines_created,
        'cost_material', ROUND(v_cost_material, 2),
        'cost_packaging', ROUND(v_cost_packaging, 2),
        'cost_accessories_kit', ROUND(v_cost_accessories, 2),
        'cost_printing', ROUND(v_cost_printing, 2)
    );
END;
$$;

-- ==============================================================================
-- 7. TRIGGERS NÃO-DESTRUTIVOS EM `ml_sales_orders` E `shopee_sales_orders`
--    Disparam apenas em INSERT ou mudança de `status`/`quantity`, com trava de profundidade
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.trg_fn_ml_sales_orders_bom_fifo()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE'
       AND OLD.status IS NOT DISTINCT FROM NEW.status
       AND OLD.quantity IS NOT DISTINCT FROM NEW.quantity THEN
        RETURN NEW;
    END IF;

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
        false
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
BEGIN
    IF pg_trigger_depth() > 1 THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'UPDATE'
       AND OLD.status IS NOT DISTINCT FROM NEW.status
       AND OLD.quantity IS NOT DISTINCT FROM NEW.quantity THEN
        RETURN NEW;
    END IF;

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
        false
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
            AFTER INSERT OR UPDATE OF status, quantity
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
            AFTER INSERT OR UPDATE OF status, quantity
            ON public.shopee_sales_orders
            FOR EACH ROW
            EXECUTE FUNCTION public.trg_fn_shopee_sales_orders_bom_fifo();
    END IF;
END $$;

-- ==============================================================================
-- 8. RPC: REAPROVEITAMENTO MANUAL DE INSUMO EM DEVOLUÇÃO PÓS-ENVIO (OPÇÃO A)
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.fn_restock_post_shipment_consumption(
    p_consumption_id UUID,
    p_organization_id UUID,
    p_user_id UUID,
    p_reason TEXT DEFAULT 'Reaproveitamento físico confirmado após devolução'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_cons RECORD;
BEGIN
    SELECT *
    INTO v_cons
    FROM public.sale_material_consumptions c
    WHERE c.id = p_consumption_id
      AND (
          (p_organization_id IS NOT NULL AND c.organization_id = p_organization_id)
          OR (p_organization_id IS NULL AND c.organization_id IS NULL AND c.user_id = p_user_id)
      )
    FOR UPDATE;

    IF v_cons.id IS NULL THEN
        RAISE EXCEPTION 'Registro de consumo não encontrado para esta empresa.';
    END IF;

    IF v_cons.status = 'reversed' THEN
        RETURN jsonb_build_object('success', true, 'already_reversed', true);
    END IF;

    IF v_cons.batch_id IS NOT NULL THEN
        UPDATE public.material_batches b
        SET
            quantidade_atual = b.quantidade_atual + v_cons.quantidade_consumida,
            custo_consumido_acumulado = GREATEST(0.00, b.custo_consumido_acumulado - v_cons.custo_total_aplicado),
            status = CASE
                WHEN b.status = 'esgotado' AND (b.quantidade_atual + v_cons.quantidade_consumida) > 0 THEN 'ativo'
                ELSE b.status
            END,
            esgotado_em = CASE
                WHEN (b.quantidade_atual + v_cons.quantidade_consumida) > 0 THEN NULL
                ELSE b.esgotado_em
            END
        WHERE b.id = v_cons.batch_id;
    END IF;

    UPDATE public.sale_material_consumptions
    SET
        status = 'reversed',
        reversed_at = timezone('utc'::text, now()),
        reversal_type = 'manual_restock',
        reversal_reason = COALESCE(NULLIF(TRIM(p_reason), ''), 'Reaproveitamento físico confirmado')
    WHERE id = v_cons.id;

    PERFORM public.fn_refresh_raw_material_summary(v_cons.raw_material_id);

    RETURN jsonb_build_object(
        'success', true,
        'consumption_id', v_cons.id,
        'restored_quantity', v_cons.quantidade_consumida
    );
END;
$$;

-- ==============================================================================
-- 9. RPC: RASTREABILIDADE COMPLETA E LUCRO ACUMULADO POR LOTE (`material_batches`)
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
            COALESCE(ml.net_operational_profit, sh.net_operational_profit, 0.00) AS net_operational_profit
        FROM batch_consumptions bc
        LEFT JOIN public.ml_sales_orders ml
            ON bc.platform = 'mercadolivre' AND ml.id = bc.order_table_id
        LEFT JOIN public.shopee_sales_orders sh
            ON bc.platform = 'shopee' AND sh.id = bc.order_table_id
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

-- ==============================================================================
-- 10. RPC OPCIONAL IDEMPOTENTE: IMPORTAR BOBINAS/LOTES ATUAIS DE `erp_ppf_rolls`
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.fn_import_legacy_ppf_to_raw_materials(
    p_organization_id UUID,
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_roll RECORD;
    v_lot RECORD;
    v_material_id UUID;
    v_width_mm NUMERIC(18, 4);
    v_imported_materials INTEGER := 0;
    v_imported_batches INTEGER := 0;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'erp_ppf_rolls'
    ) THEN
        RETURN jsonb_build_object('imported_materials', 0, 'imported_batches', 0);
    END IF;

    FOR v_roll IN
        SELECT *
        FROM public.erp_ppf_rolls r
        WHERE (
            (p_organization_id IS NOT NULL AND r.organization_id = p_organization_id)
            OR (p_organization_id IS NULL AND r.organization_id IS NULL AND r.user_id = p_user_id)
        )
    LOOP
        SELECT id INTO v_material_id
        FROM public.raw_materials
        WHERE legacy_ppf_roll_id = v_roll.id;

        v_width_mm := GREATEST(COALESCE(v_roll.roll_width_cm, 152.00), 1.00) * 10.0;

        IF v_material_id IS NULL THEN
            INSERT INTO public.raw_materials (
                organization_id,
                user_id,
                codigo,
                nome,
                categoria,
                unidade_base,
                cost_bucket,
                largura_padrao_cm,
                comprimento_padrao_m,
                perda_padrao_pct,
                estoque_minimo_alerta,
                legacy_ppf_roll_id,
                notas,
                ativo
            ) VALUES (
                v_roll.organization_id,
                v_roll.user_id,
                v_roll.code,
                v_roll.name,
                'bobina_area',
                'mm2',
                'material',
                GREATEST(COALESCE(v_roll.roll_width_cm, 152.00), 1.00),
                GREATEST(COALESCE(v_roll.roll_length_m, 15.00), 0.10),
                LEAST(GREATEST(COALESCE(v_roll.default_waste_margin_pct, 0.00), 0.00), 95.00),
                ROUND(GREATEST(COALESCE(v_roll.min_alert_meters, 0), 0) * 1000.0 * v_width_mm, 4),
                v_roll.id,
                v_roll.notes,
                COALESCE(v_roll.active, true)
            )
            RETURNING id INTO v_material_id;

            v_imported_materials := v_imported_materials + 1;
        END IF;

        IF EXISTS (
            SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'erp_ppf_roll_lots'
        ) THEN
            FOR v_lot IN
                SELECT *
                FROM public.erp_ppf_roll_lots l
                WHERE l.ppf_roll_id = v_roll.id
                ORDER BY l.purchase_date ASC, l.created_at ASC
            LOOP
                IF NOT EXISTS (
                    SELECT 1 FROM public.material_batches mb WHERE mb.legacy_ppf_lot_id = v_lot.id
                ) THEN
                    INSERT INTO public.material_batches (
                        organization_id,
                        user_id,
                        raw_material_id,
                        supplier_id,
                        fornecedor,
                        codigo_lote,
                        nota_fiscal,
                        data_compra,
                        custo_total_pago,
                        quantidade_inicial,
                        quantidade_atual,
                        largura_cm,
                        comprimento_m,
                        status,
                        esgotado_em,
                        legacy_ppf_lot_id,
                        notas
                    ) VALUES (
                        v_lot.organization_id,
                        v_lot.user_id,
                        v_material_id,
                        v_lot.supplier_id,
                        v_lot.supplier_name,
                        v_lot.lot_code,
                        v_lot.invoice_number,
                        COALESCE(v_lot.purchase_date, CURRENT_DATE),
                        GREATEST(COALESCE(v_lot.total_purchase_cost, 0.00), 0.00),
                        ROUND(GREATEST(v_lot.initial_meters, 0.001) * 1000.0 * (GREATEST(COALESCE(v_lot.roll_width_cm, v_roll.roll_width_cm, 152.00), 1.00) * 10.0), 4),
                        ROUND(GREATEST(v_lot.remaining_meters, 0.000) * 1000.0 * (GREATEST(COALESCE(v_lot.roll_width_cm, v_roll.roll_width_cm, 152.00), 1.00) * 10.0), 4),
                        GREATEST(COALESCE(v_lot.roll_width_cm, v_roll.roll_width_cm, 152.00), 1.00),
                        GREATEST(v_lot.initial_meters, 0.01),
                        CASE
                            WHEN v_lot.status = 'archived' THEN 'arquivado'
                            WHEN v_lot.status = 'exhausted' OR v_lot.remaining_meters <= 0 THEN 'esgotado'
                            ELSE 'ativo'
                        END,
                        v_lot.exhausted_at,
                        v_lot.id,
                        v_lot.notes
                    );
                    v_imported_batches := v_imported_batches + 1;
                END IF;
            END LOOP;
        END IF;

        PERFORM public.fn_refresh_raw_material_summary(v_material_id);
    END LOOP;

    RETURN jsonb_build_object(
        'imported_materials', v_imported_materials,
        'imported_batches', v_imported_batches
    );
END;
$$;

-- ==============================================================================
-- 11. ROW LEVEL SECURITY (RLS) MULTI-TENANT ESTRITA
-- ==============================================================================
ALTER TABLE public.raw_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.material_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_recipes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_recipe_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_material_consumptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "raw_materials_tenant_all" ON public.raw_materials;
CREATE POLICY "raw_materials_tenant_all"
    ON public.raw_materials FOR ALL TO authenticated
    USING (
        (organization_id IS NOT NULL AND organization_id IN (
            SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
        ))
        OR (organization_id IS NULL AND user_id = auth.uid())
    )
    WITH CHECK (
        (organization_id IS NOT NULL AND organization_id IN (
            SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
        ))
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

DROP POLICY IF EXISTS "material_batches_tenant_all" ON public.material_batches;
CREATE POLICY "material_batches_tenant_all"
    ON public.material_batches FOR ALL TO authenticated
    USING (
        (organization_id IS NOT NULL AND organization_id IN (
            SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
        ))
        OR (organization_id IS NULL AND user_id = auth.uid())
    )
    WITH CHECK (
        (organization_id IS NOT NULL AND organization_id IN (
            SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
        ))
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

DROP POLICY IF EXISTS "product_recipes_tenant_all" ON public.product_recipes;
CREATE POLICY "product_recipes_tenant_all"
    ON public.product_recipes FOR ALL TO authenticated
    USING (
        (organization_id IS NOT NULL AND organization_id IN (
            SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
        ))
        OR (organization_id IS NULL AND user_id = auth.uid())
    )
    WITH CHECK (
        (organization_id IS NOT NULL AND organization_id IN (
            SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
        ))
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

DROP POLICY IF EXISTS "product_recipe_items_tenant_all" ON public.product_recipe_items;
CREATE POLICY "product_recipe_items_tenant_all"
    ON public.product_recipe_items FOR ALL TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.product_recipes pr
            WHERE pr.id = product_recipe_items.recipe_id
              AND (
                  (pr.organization_id IS NOT NULL AND pr.organization_id IN (
                      SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
                  ))
                  OR (pr.organization_id IS NULL AND pr.user_id = auth.uid())
              )
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.product_recipes pr
            WHERE pr.id = product_recipe_items.recipe_id
              AND (
                  (pr.organization_id IS NOT NULL AND pr.organization_id IN (
                      SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
                  ))
                  OR (pr.organization_id IS NULL AND pr.user_id = auth.uid())
              )
        )
    );

DROP POLICY IF EXISTS "sale_material_consumptions_tenant_all" ON public.sale_material_consumptions;
CREATE POLICY "sale_material_consumptions_tenant_all"
    ON public.sale_material_consumptions FOR ALL TO authenticated
    USING (
        (organization_id IS NOT NULL AND organization_id IN (
            SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
        ))
        OR (organization_id IS NULL AND user_id = auth.uid())
    )
    WITH CHECK (
        (organization_id IS NOT NULL AND organization_id IN (
            SELECT organization_id FROM public.user_profiles WHERE id::text = auth.uid()::text
        ))
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.raw_materials TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.material_batches TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_recipes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_recipe_items TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.sale_material_consumptions TO authenticated;

GRANT EXECUTE ON FUNCTION public.fn_refresh_raw_material_summary(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_process_sale_bom_fifo(UUID, UUID, TEXT, UUID, TEXT, TEXT, TIMESTAMPTZ, TEXT, TIMESTAMPTZ, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, BOOLEAN) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_restock_post_shipment_consumption(UUID, UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_get_material_batch_details(UUID, UUID, UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_import_legacy_ppf_to_raw_materials(UUID, UUID) TO authenticated, service_role;

COMMENT ON TABLE public.raw_materials IS 'Catálogo mestre de insumos variáveis e unitários (Bobinas PPF em mm², Filamentos 3D em g, Embalagens/Acessórios em un/cm)';
COMMENT ON TABLE public.material_batches IS 'Lotes de compra de insumos com saldo PEPS (FIFO), custo unitário de alta precisão e rastreio de rendimento';
COMMENT ON TABLE public.product_recipes IS 'Cabeçalho da Ficha Técnica (BOM) vinculada a anúncios/variações ou SKUs do Mercado Livre e Shopee';
COMMENT ON TABLE public.product_recipe_items IS 'Composição de insumos e medidas de corte por 1 unidade vendida na Ficha Técnica (BOM)';
COMMENT ON TABLE public.sale_material_consumptions IS 'Ledger imutável de baixas e estornos PEPS por venda com custo histórico congelado';
