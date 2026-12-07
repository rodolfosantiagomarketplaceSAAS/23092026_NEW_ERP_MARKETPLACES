# Correção Cirúrgica de Repasse ML: Frete Diferido (CXDE/d2c) e Estorno de Campanha (sale_fee)

## Goal
Garantir conciliação exata ao centavo do Repasse Vendedor, Frete Vendedor e Estorno de Campanha com a API oficial do Mercado Livre / Mercado Pago, cobrindo envios `CXDE`/`d2c` faturados fora de `charges_details` (ex.: `#2000016375455089` → `R$ 46,42` e `#2000016099518793` → `R$ 36,70`) e subsídios de campanhas co-participadas `funding_mode: "sale_fee"` (`+R$ 0,66`), sem regressão no ERP.

## Tasks
- [x] Task 1: Criar branch dedicada `fix/ml-repasse-cxde-and-campaign-rebate` e documentar plano técnico → Verify: `git branch --show-current` retorna a branch criada.
- [x] Task 2: Atualizar `apps/web/src/lib/mercadolivre/financial-reconciliation.ts` e `apps/web/src/lib/mercadolivre/sales-sync.ts` para: (a) aplicar `shipmentSellerCost` (`/shipments/{id}/costs`) quando `charges_details` omitir `shp_*` (`CXDE`), mantendo rateio exato em carrinhos `ml_pack_id`; (b) neutralizar frete do comprador embutido em `shp_*` quando `shipping_amount = 0`; (c) extrair `GET /orders/{id}/discounts` em vendas com `order_has_discount` e recompor comissão bruta + `ml_promo_rebate` quando `funding_mode === "sale_fee"` → Verify: `npx tsc --noEmit` sem erros.
- [x] Task 3: Expandir `apps/web/src/lib/mercadolivre/__tests__/ml-sales-reconcile.test.ts` com os payloads reais das vendas `#2000016099518793` (`R$ 36,70`, estorno `+R$ 0,66`, frete `R$ 6,85`), `#2000016375455089` (`R$ 46,42`, frete `R$ 8,15`), `#2000017781704224` e `#2000017695858870`, preservando todos os testes existentes → Verify: suíte `ml-sales-reconcile.test.ts` e `ml-sales.test.ts` 100% aprovadas.
- [x] Task 4: Ressincronizar de forma não-destrutiva no Supabase os pedidos afetados pelas regras `CXDE` e campanhas `sale_fee` (preservando `assigned_seller_id`, `verified_at`, `shipped_at_manual` e `cost_snapshot_locked`) → Verify: consulta aos registros no banco comprova `R$ 36,70` na `#2000016099518793` e `R$ 46,42` na `#2000016375455089`.
- [x] Task 5: Executar validação completa (`npm run lint`, `npx tsc --noEmit` e scripts de auditoria aplicáveis) → Verify: zero erros de compilação, tipagem ou lint.

## Done When
- [x] Vendas `#2000016099518793` (`R$ 36,70`, comissão `R$ 5,85` + estorno `+R$ 0,66`, frete `R$ 6,85`) e `#2000016375455089` (`R$ 46,42`, comissão `R$ 7,44`, frete `R$ 8,15`) conciliam ao centavo no banco e na UI.
- [x] Demais vendas históricas, carrinhos multi-item (`pack_id`), custos PEPS e datas manuais de envio permanecem 100% intactos.
