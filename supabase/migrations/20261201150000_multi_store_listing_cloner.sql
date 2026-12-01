-- ==============================================================================
-- SAAS DE GESTÃO DE MARKETPLACES E ERP (PADRÃO TINY & BLING MULTI-LOJA)
-- Migration: 20261201150000_multi_store_listing_cloner.sql
-- Módulo: Clonador de Anúncios Multi-Loja (ML -> ML & ML -> Shopee Open Platform V2)
--
-- GARANTIA DE ZERO REGRESSÃO (100% ADITIVA):
--   * NENHUMA coluna, trigger, constraint ou dado existente é removido ou alterado.
--   * Adiciona colunas opcionais `source_listing_id`, `source_account_id` e
--     `target_account_id` em `my_listings` e `erp_listing_links` para rastrear
--     a árvore de clonagem vinculada ao mesmo SKU / Produto Mestre ERP.
--   * Cria a tabela dedicada `listing_clone_logs` com auditoria completa de
--     payload enviado, resposta da API, status (`pending`, `success`, `error`) e RLS.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ==============================================================================
-- 1. RASTREABILIDADE DE ORIGEM/DESTINO EM `my_listings` (100% NULLABLE / ADITIVO)
-- ==============================================================================
ALTER TABLE public.my_listings
    ADD COLUMN IF NOT EXISTS source_listing_id TEXT,
    ADD COLUMN IF NOT EXISTS source_account_id UUID REFERENCES public.marketplace_integrations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS target_account_id UUID REFERENCES public.marketplace_integrations(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_my_listings_source_listing
    ON public.my_listings(source_listing_id)
    WHERE source_listing_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_my_listings_target_account
    ON public.my_listings(target_account_id)
    WHERE target_account_id IS NOT NULL;

-- ==============================================================================
-- 2. VÍNCULO MULTI-LOJA CENTRALIZADO EM `erp_listing_links` (ESTILO TINY / BLING)
--    Permite rastrear de qual anúncio original o vínculo de SKU/Produto/Kit/PPF
--    foi herdado e em qual conta conectada ele foi publicado.
-- ==============================================================================
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'erp_listing_links'
    ) THEN
        ALTER TABLE public.erp_listing_links
            ADD COLUMN IF NOT EXISTS source_listing_id TEXT,
            ADD COLUMN IF NOT EXISTS target_account_id UUID REFERENCES public.marketplace_integrations(id) ON DELETE SET NULL;

        CREATE INDEX IF NOT EXISTS idx_erp_listing_links_source_listing
            ON public.erp_listing_links(source_listing_id)
            WHERE source_listing_id IS NOT NULL;

        CREATE INDEX IF NOT EXISTS idx_erp_listing_links_target_account
            ON public.erp_listing_links(target_account_id)
            WHERE target_account_id IS NOT NULL;
    END IF;
END $$;

-- ==============================================================================
-- 3. TABELA DE HISTÓRICO E AUDITORIA: `listing_clone_logs`
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.listing_clone_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,

    -- Origem
    source_platform TEXT NOT NULL DEFAULT 'mercadolivre'
        CHECK (source_platform IN ('mercadolivre', 'shopee')),
    source_listing_id TEXT NOT NULL CHECK (char_length(trim(source_listing_id)) >= 2),
    source_account_id UUID REFERENCES public.marketplace_integrations(id) ON DELETE SET NULL,
    source_seller_id TEXT,
    source_store_name TEXT,

    -- Destino
    target_platform TEXT NOT NULL
        CHECK (target_platform IN ('mercadolivre', 'shopee')),
    target_account_id UUID REFERENCES public.marketplace_integrations(id) ON DELETE SET NULL,
    target_seller_id TEXT,
    target_store_name TEXT,

    -- Vínculo Centralizador ERP (SKU / Produto / Kit / Bobina PPF)
    erp_product_id UUID REFERENCES public.erp_products(id) ON DELETE SET NULL,
    sku TEXT,

    -- Resultado da Publicação
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'success', 'error')),
    created_external_id TEXT,
    created_permalink TEXT,
    published_title TEXT,
    published_price NUMERIC(12, 2),
    published_quantity INTEGER,
    initial_status TEXT,

    -- Payloads de Diagnóstico (sempre sanitizados, NUNCA contendo tokens)
    request_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    response_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
    error_code TEXT,
    error_message TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_listing_clone_logs_org_created
    ON public.listing_clone_logs(organization_id, created_at DESC)
    WHERE organization_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_listing_clone_logs_user_created
    ON public.listing_clone_logs(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_listing_clone_logs_source_listing
    ON public.listing_clone_logs(source_listing_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_listing_clone_logs_target_account
    ON public.listing_clone_logs(target_account_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_listing_clone_logs_updated_at ON public.listing_clone_logs;
CREATE TRIGGER trg_listing_clone_logs_updated_at
    BEFORE UPDATE ON public.listing_clone_logs
    FOR EACH ROW
    EXECUTE FUNCTION public.trigger_set_timestamp();

-- ==============================================================================
-- 4. RLS MULTI-TENANT ESTRITO EM `listing_clone_logs`
-- ==============================================================================
ALTER TABLE public.listing_clone_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tenant members can select listing_clone_logs" ON public.listing_clone_logs;
CREATE POLICY "Tenant members can select listing_clone_logs"
    ON public.listing_clone_logs FOR SELECT
    USING (
        organization_id = public.get_current_user_org_id()
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

DROP POLICY IF EXISTS "Tenant members can insert listing_clone_logs" ON public.listing_clone_logs;
CREATE POLICY "Tenant members can insert listing_clone_logs"
    ON public.listing_clone_logs FOR INSERT
    WITH CHECK (
        organization_id = public.get_current_user_org_id()
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

DROP POLICY IF EXISTS "Tenant members can update listing_clone_logs" ON public.listing_clone_logs;
CREATE POLICY "Tenant members can update listing_clone_logs"
    ON public.listing_clone_logs FOR UPDATE
    USING (
        organization_id = public.get_current_user_org_id()
        OR (organization_id IS NULL AND user_id = auth.uid())
    )
    WITH CHECK (
        organization_id = public.get_current_user_org_id()
        OR (organization_id IS NULL AND user_id = auth.uid())
    );

GRANT SELECT, INSERT, UPDATE ON public.listing_clone_logs TO authenticated, service_role;
