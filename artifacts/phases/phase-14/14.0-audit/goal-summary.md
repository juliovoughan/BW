# Blackwater Engine — Goal 14.0

**COMPLETE** — Architecture Audit & Master Execution Plan. Auditoria realizada em 27–28 de novembro de 2026 sobre `main@e84bfdf94d3ff46f2df010ca7a8cdc13e90352ef`, com runtime de `545c0c1`. A conclusão aplica-se aos 22 critérios de auditoria. [Baseline](../BASELINE.md) · [Rastreabilidade](requirement-traceability.json)

## Descobertas

- A Action Foundation cobre oito tipos de intenção de NPC nos workloads `phase12` e `phase13`. Uma fixture executa uma sequência heterogénea submetida e o rastreio natural confirma convivência e execução incremental. O produtor do cache atual prepara janelas futuras de trabalho; a preparação autónoma da sequência heterogénea completa permanece ausente. [Contratos](action-foundation-map.md) · [Rastreio](action-queue-audit.md)
- A admissão com oito entradas pode eliminar um resultado terminal ainda referenciado pelo passo em curso de um objetivo. A poda normal preserva esse resultado. A sonda comprovou a perda da referência no núcleo; o efeito no comportamento em execução e a frequência populacional são desconhecidos. O critério de retenção fica registado em BW14-QUEUE-004. [Fronteira canónica](canonical-derived-audit.md) · [Resultado da sonda](queue-retention-probe.json)
- O cache de planos usa RAM em `phase13`. A persistência é possível via BCCS e depende da integração explícita no anfitrião. Os testes existentes cobrem janelas de trabalho, isolamento e recuperação em cenários dirigidos. A cobertura geral de planos, rotas e disco cheio permanece por validar. [Auditoria do cache](cache-audit.md)
- A criação padrão usa `phase04`; o restauro preserva o workload gravado e usa `phase03` para saves sem seletor. Os três cérebros operam com os limites e exceções existentes. A fila é comum e a profundidade de trabalho da Fase 13 é de sessão, sem adaptação ao LOD. [Workloads](runtime-workload-matrix.md) · [LOD](lod-audit.md)
- Foram mapeados seis grupos de bypasses deliberados, com testes atuais, riscos e condições de migração. A viagem do jogador em `phase13` já é retomável pelo motor de mobilidade. Os percursos sistémicos permanecem identificados por domínio. [Bypasses](legacy-bypasses.md)
- A janela histórica de três dias estabelece o aumento observado de pernas com movimento, mas o pico alimentar no quarto dia pertence a outro ensaio. O histórico permite classificar somente 64,7% das falhas do ARP. As três causas permanecem abertas para 14.1, com seed histórica e sete checkpoints localizados. [Plano diagnóstico](behavioral-diagnostics-plan.md) · [Handoff](handoff-14.1.md)

## Requisitos e evidência

101 registos, incluindo 49 históricos. Estados finais: 27 `VERIFIED` (22 da auditoria e cinco históricos), 14 `PARTIAL`, 15 `NOT_VERIFIED`, 14 `NOT_RUN`, 26 `DEFERRED`, três `SUPERSEDED`, um `FAILED` e um `BLOCKED`. A retenção na fila é o critério de produto atualmente reprovado. O replay comparável é o critério bloqueado. [Inventário](../REQUIREMENTS.md) · [JSON](../requirements.json) · [Backlog](../BACKLOG.md)

`npm run check` terminou com código 0, 757 testes em 116 ficheiros, TypeScript, conteúdo e build. Sete ficheiros com 69 testes foram reexecutados para os contratos principais. A fixture de sequência e os rastreios dirigidos foram verificados separadamente. A sonda de 24 residentes durante um dia reproduziu o mesmo hash em profundidades 1/3/5 e no controlo sem observação de submissões. A validação documental confirma ligações, hashes, dependências e os estados em Markdown e JSON. [Log da baseline](checks.log) · [Log dirigido](focused-checks.log) · [Fixture](queue-fixture-test.log) · [Rastreio](queue-trace.json) · [Verificação final](verification.log)

## Alterações e desvios

Foram adicionados o diretório da Fase 14, os relatórios técnicos, o pedido arquivado, o registo de requisitos, as sondas de fila, o verificador documental e o índice em TXT. O diff de produção face à baseline é vazio e a evidência das fases anteriores foi preservada. O trabalho foi retomado após uma interrupção do ambiente e uma redistribuição de auditorias. O novo critério de retenção foi acrescentado com ID próprio, conforme a evidência. Os parâmetros operacionais exatos de repetições, aquecimento e limiares de promoção serão fixados antes das medições nas etapas responsáveis. [Protocolo](../EXECUTION_PROTOCOL.md) · [Plano mestre](../MASTER_PLAN.md) · [Matriz](../TEST_MATRIX.md) · [Histórico](../../../../CHANGELOG_FASE_14.txt)

## Bloqueios e próxima etapa

A etapa seguinte requer autorização explícita, destino com capacidade persistente e um runner instrumentado que possa retomar a candidata `phase13` no replay de 3.000 residentes. Os checkpoints externos foram inspecionados estruturalmente. O restauro integral, o replay até ao dia 5 e o diagnóstico causal ficam pendentes. Este relatório e os artefactos integram o commit dedicado da Etapa 14.0. [Bloqueios](../BLOCKERS.md) · [Retoma](handoff-14.1.md)
