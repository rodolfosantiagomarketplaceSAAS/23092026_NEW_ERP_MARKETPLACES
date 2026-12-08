-- ==============================================================================
-- SAAS DE GESTÃO DE MARKETPLACES E ERP (PADRÃO TINY & BLING)
-- Migration: 20261208110000_create_telegram_operational_alerts.sql
-- Módulo: Alertas Operacionais no Telegram (Multi-CNPJ Mercado Livre & Shopee)
--
-- GARANTIA DE PRESERVAÇÃO TOTAL (ZERO IMPACTO EM TABELAS EXISTENTES):
--   1. Cria APENAS duas tabelas novas e independentes:
--        - `public.telegram_alert_configs`
--        - `public.telegram_notification_logs`
--   2. Nenhuma tabela, coluna, constraint, trigger ou função existente é alterada.
--   3. Garante idempotência rigorosa via `UNIQUE (platform, store_id, event_type, resource_id)`
--      em `public.telegram_notification_logs` para impedir alertas duplicados.
-- ==============================================================================

-- 1. TABELA DE CONFIGURAÇÃO DE ALERTAS DO TELEGRAM (`telegram_alert_configs`)
CREATE TABLE IF NOT EXISTS public.telegram_alert_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    chat_id TEXT NOT NULL DEFAULT '',
    topic_id_sales INTEGER,
    topic_id_returns INTEGER,
    topic_id_system INTEGER,
    notify_sales BOOLEAN NOT NULL DEFAULT true,
    notify_returns BOOLEAN NOT NULL DEFAULT true,
    store_aliases JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_telegram_alert_configs_org
    ON public.telegram_alert_configs(organization_id)
    WHERE organization_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_telegram_alert_configs_user
    ON public.telegram_alert_configs(user_id)
    WHERE organization_id IS NULL AND user_id IS NOT NULL;

COMMENT ON TABLE public.telegram_alert_configs IS
    'Configuração de supergrupo, tópicos (message_thread_id) e apelidos de lojas para alertas operacionais no Telegram.';

-- 2. TABELA DE LOGS E IDEMPOTÊNCIA DE NOTIFICAÇÕES (`telegram_notification_logs`)
CREATE TABLE IF NOT EXISTS public.telegram_notification_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID REFERENCES public.organizations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    platform TEXT NOT NULL CHECK (platform IN ('mercadolivre', 'shopee')),
    store_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('sale', 'return')),
    resource_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('sent', 'failed')),
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),

    CONSTRAINT uq_telegram_notification_logs_dedup
        UNIQUE (platform, store_id, event_type, resource_id)
);

CREATE INDEX IF NOT EXISTS idx_telegram_notification_logs_recent
    ON public.telegram_notification_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_telegram_notification_logs_org_recent
    ON public.telegram_notification_logs(organization_id, created_at DESC)
    WHERE organization_id IS NOT NULL;

COMMENT ON TABLE public.telegram_notification_logs IS
    'Ledger de auditoria e barreira única de idempotência contra disparos duplicados de webhooks no Telegram.';

-- 3. ROW LEVEL SECURITY (RLS) MULTI-TENANT
ALTER TABLE public.telegram_alert_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_notification_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "telegram_alert_configs_tenant_all" ON public.telegram_alert_configs;
CREATE POLICY "telegram_alert_configs_tenant_all"
    ON public.telegram_alert_configs FOR ALL TO authenticated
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

DROP POLICY IF EXISTS "telegram_notification_logs_tenant_all" ON public.telegram_notification_logs;
CREATE POLICY "telegram_notification_logs_tenant_all"
    ON public.telegram_notification_logs FOR ALL TO authenticated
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

GRANT SELECT, INSERT, UPDATE, DELETE ON public.telegram_alert_configs TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.telegram_notification_logs TO authenticated, service_role;
