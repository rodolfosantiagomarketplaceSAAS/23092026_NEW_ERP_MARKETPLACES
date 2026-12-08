# Direcionamento de Compras/Lotes de Insumos por Loja e Vendedor (PEPS Escopado)

## Objetivo
Permitir que cada lote de compra de insumo (`material_batches`) seja direcionado opcionalmente para **0, 1 ou múltiplas Lojas** (`SANTFELICE`, `RNPELICULAS_PPF`, contas Shopee; vazio = Todas as Lojas / Uso Geral) e **0, 1 ou múltiplos Vendedores** (`public.sellers`: `SOCIEDADE`, `Rodolfo`, `X e Y`, etc.; vazio = Todos os Vendedores / Uso Geral), com consumo PEPS isolado por especificidade e realocação automática quando o vendedor da venda é atribuído ou alterado na Gestão Diária.

## Decisões Arquiteturais Confirmadas
1. **Prioridade e Isolamento PEPS (FIFO Escopado):**
   - Elegibilidade do lote para uma venda `(store_key, assigned_seller_id)`:
     - `(cardinality(target_store_keys) = 0 OR store_key = ANY(target_store_keys))`
     - E `(cardinality(target_seller_ids) = 0 OR assigned_seller_id = ANY(target_seller_ids))`
   - Ordem de prioridade entre lotes elegíveis:
     1. **Especificidade 3:** Loja específica + Vendedor específico (`target_store_keys` + `target_seller_ids`)
     2. **Especificidade 2:** Vendedor específico em qualquer loja (`target_seller_ids`)
     3. **Especificidade 1:** Loja específica para qualquer vendedor (`target_store_keys`)
     4. **Especificidade 0:** Uso Geral (sem restrição de loja nem vendedor)
     5. Dentro do mesmo nível de especificidade: `data_compra ASC, created_at ASC` (PEPS estrito).
   - **Isolamento Absoluto:** Um lote restrito ao vendedor `SOCIEDADE` ou à loja `SANTFELICE` jamais é consumido por vendas de outro vendedor ou de outra loja (nem por vendas ainda sem vendedor atribuído).
2. **Realocação Automática ao Atribuir/Trocar Vendedor na Gestão Diária:**
   - Quando `assigned_seller_id` muda em `ml_sales_orders` ou `shopee_sales_orders` (pedido válido `paid`/`shipped`/`delivered`), o trigger dispara `fn_process_sale_bom_fifo` com `p_reallocate_on_scope_change = true`.
   - Caso o pedido já possua baixas `consumed` (ou registro de déficit/aguardando vendedor), o motor estorna os saldos aos lotes anteriores (`reversal_type = 'scope_reallocation'`), consome o lote PEPS correspondente ao novo vendedor/loja e atualiza o custo congelado da venda (exceto se `costs_manually_edited = true`).
3. **Retrocompatibilidade Total (Zero Regressão):**
   - Colunas `target_store_keys TEXT[] NOT NULL DEFAULT '{}'` e `target_seller_ids UUID[] NOT NULL DEFAULT '{}'` garantem que 100% dos lotes já cadastrados continuem funcionando como `Uso Geral`.
   - Fallback gracioso (`isMissingColumnError`) nas rotas Next.js caso o usuário acesse a tela antes de rodar a nova migration no Supabase SQL Editor.

## Tarefas e Critérios de Verificação
- [x] **T1 — Migration PostgreSQL (`supabase/migrations/20261207150000_add_store_and_seller_targeting_to_material_batches.sql`)**
  - Adicionar `target_store_keys` e `target_seller_ids` + índices GIN em `public.material_batches`.
  - Expandir constraint de `reversal_type` em `public.sale_material_consumptions` com `'scope_reallocation'`.
  - Atualizar `fn_process_sale_bom_fifo`, `trg_fn_ml_sales_orders_bom_fifo`, `trg_fn_shopee_sales_orders_bom_fifo`, triggers `AFTER INSERT OR UPDATE OF status, quantity, assigned_seller_id`, `fn_process_period_sales_bom_fifo` e `fn_get_material_batch_details`.
- [x] **T2 — Tipagens, Validadores Zod, Helpers PEPS e APIs Next.js**
  - Atualizar `apps/web/src/types/insumos.ts` (`MaterialBatch`, `InsumosSellerOption`, `BatchTraceabilityDetails`, `InsumosOverviewResponse`).
  - Atualizar `apps/web/src/lib/validators/insumos.ts` (`createMaterialBatchSchema`, `updateMaterialBatchSchema`, `createRawMaterialSchema`).
  - Adicionar helpers puros de matching/especificidade PEPS e filtro de escopo em `apps/web/src/lib/insumos/unit-conversions.ts`.
  - Atualizar `/api/insumos/overview`, `/api/insumos/batches`, `/api/insumos/materials` e `/api/insumos/consumptions`.
- [x] **T3 — Interface de Usuário (Modais de Compra/Edição, Filtros por Loja/Vendedor e Badges)**
  - Seletores multi-loja e multi-vendedor (chips) em `MaterialBatchPurchaseModal.tsx`, `RawMaterialFormModal.tsx` (1º lote opcional) e `BatchEditAdjustModal.tsx`.
  - Filtros superiores por **Loja** e **Vendedor** + recálculo dinâmico de saldo e Capital em Estoque PEPS (`R$`) + badges de direcionamento em `InsumosLotsTab.tsx` e `BatchTraceabilityDrawer.tsx`.
- [x] **T4 — Testes Automatizados & Build**
  - Testes unitários cobrindo os 3 cenários reais solicitados pelo usuário, fallback Uso Geral, isolamento estrito e realocação.
  - Verificação completa com `npx tsc --noEmit`, `npm run typecheck` e `npm run build`.
