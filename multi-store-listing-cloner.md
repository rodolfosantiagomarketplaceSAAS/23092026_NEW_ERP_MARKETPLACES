# Multi-Store Listing Cloner (ML & Shopee V2)

## Goal
Clonar/publicar anúncios existentes entre contas conectadas (ML → ML com suporte User Products e ML → Shopee Open Platform V2) de forma 100% aditiva, herdando vínculo de SKU/Produto Mestre no ERP e registrando auditoria em `listing_clone_logs`.

## Tasks
- [x] Criar branch `feature/multi-store-listing-cloner` e mapear arquitetura existente
- [x] Criar migration aditiva `supabase/migrations/20261201150000_multi_store_listing_cloner.sql` (`source_listing_id`, `target_account_id`, `listing_clone_logs` + RLS) → Verify: SQL idempotente sem mutações destrutivas
- [x] Implementar tipagens (`src/types/listing-cloner.ts`) e schemas Zod (`src/lib/validators/listing-cloner.ts`) → Verify: `tsc --noEmit`
- [x] Implementar adapters isolados ML (`ml-cloner-adapter.ts`), Shopee V2 (`shopee-cloner-adapter.ts`) e orquestrador (`listing-cloner-service.ts`) → Verify: testes unitários de sanitização, User Products fallback e assinatura Shopee
- [x] Criar rotas `GET /api/listings/[id]/clone-preview` e `POST /api/listings/clone` → Verify: autenticação Fail-Closed + validação Zod + logs em `listing_clone_logs`
- [x] Criar `MultiStoreCloneDrawer.tsx` e plugar botão discreto de clonar em `MyListingsTable.tsx` → Verify: zero regressão visual no Catálogo
- [x] Executar `tsc --noEmit` (`apps/web` e `packages/types`) e suíte de testes unitários → Verify: zero erros (10/10 testes aprovados)

## Done When
- [x] Anúncio de uma loja ML pode ser pré-visualizado, validado contra atributos obrigatórios da categoria destino (ML ou Shopee), ajustado no Drawer e publicado na loja destino com vínculo automático ao produto ERP e log completo.
- [x] `tsc --noEmit` e testes passando sem erros.
