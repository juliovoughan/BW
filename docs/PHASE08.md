# Fase 08 — auditoria concluída de 3.000 habitantes / 60 dias

Esta fase observou a engine existente. **Não acrescentou mecânicas nem alterou balanceamento, necessidades, prioridades, salários, preços, RNG ou regras de produção.** O código operacional mantém o conteúdo de `999fc2f` (runtime SHA256 `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`). As ferramentas do ensaio foram congeladas em `04a7b56`.

A execução original decorreu em **5 de novembro de 2026, 13:34–15:41 UTC**, com seed `phase06-endurance-v1`, workload `phase06` e CTS desligado. Foram seis processos de dez dias, 61 fronteiras completas, 1.441 leituras horárias e 40 cidadãos acompanhados. A cidade começou e terminou com 3.000 residentes. O processo declarou heap de 5 GiB num container de 8 GiB; o resultado não certifica Android físico.

O baseline limpo aprovou 504 testes em 68 ficheiros. A verificação final aprovou **517/517 testes em 73 ficheiros**, tipos, conteúdo e build. As provas adicionais da ferramenta usam o runtime real e não enfraquecem os testes anteriores.

## Os sete relatórios

1. [Resumo executivo](../artifacts/phases/phase-08/report-01-executive.md).
2. [Linha temporal, uma linha por dia](../artifacts/phases/phase-08/report-02-timeline.md) e [CSV](../artifacts/phases/phase-08/daily-metrics.csv).
3. [Rotinas e fome](../artifacts/phases/phase-08/report-03-routines.md), [análise dos casos](../artifacts/phases/phase-08/behavior-analysis.md) e [dados horários](../artifacts/phases/phase-08/hourly-needs.csv).
4. [CPU, latência e subsistemas](../artifacts/phases/phase-08/report-04-performance.md).
5. [Memória e persistência](../artifacts/phases/phase-08/report-05-memory.md).
6. [Bugs e anomalias, classificados](../artifacts/phases/phase-08/report-06-anomalies.md).
7. [Recomendações para a Fase 09](../artifacts/phases/phase-08/report-07-recommendations.md).

[Gráficos PNG/SVG](../artifacts/phases/phase-08/plots/) estão disponíveis para exportar. O [protocolo](PHASE08_PROTOCOL.md) descreve as hipóteses, fórmulas e limites.

## Conclusões principais

A fome tem causas combinadas e variáveis: stock inicial, inundação e falta de reservas, horário de sono/retalho e, mais tarde, privação monetária persistente. O snapshot final das 07:00 contém 645 residentes com fome >=90, mas refeições pendentes não são refeições concluídas. Nos 59 pares matinais comparáveis, a média de críticos caiu de 749,71 às 07:00 para 177,39 às 08:00. Isso não elimina casos como `npc-00213`, sem refeição confirmada durante 36,83 dias e com 1.780 tentativas falhadas. Trabalho não foi a causa dominante observada.

As tentativas registaram **137,11 minutos de CPU** e **127,09 de parede**, incluindo validação/persistência. O avanço lógico instrumentado consumiu cerca de 77,04 minutos de CPU. Entre as primeiras e últimas janelas, essa CPU variou +1,95%, com carga efetiva diferente; o custo total das tentativas quase duplicou, sobretudo por checkpoint e exportação.

O pico RSS foi **5.001,95 MiB**. O save passou de **13.403.060 para 370.947.442 bytes** (27,68 vezes). Ledger e recibos representam 85,82% dos bytes atribuídos às páginas finais. São estado canónico, não caches descartáveis. O crescimento não prova, sozinho, fuga de memória.

Não foram observadas violações das invariantes nos pontos verificados. Há recuperação final exata e continuações exatas de checkpoints 10→11 e 50→51, incluindo mundo, RNG e scheduler. Os primeiros 31 hashes coincidem também com a Fase 07. Essas provas não equivalem a duas execuções independentes completas de 60 dias.

## Medições parciais ou não ativas

- Presença produtiva por unidade foi reconstruída às 07:00; não mede todas as horas do turno. Motivos de cada intenção não eram persistidos.
- O disco físico foi inspecionado depois do ensaio; não existe uma série física diária retroativa.
- Journal, arquivo frio e BCCS não foram instanciados no percurso padrão. Custos não ativos não são benchmarks de custo zero.
- O controlo curto de CTS e os replays posteriores têm hardware/instrumentação/datas próprios e não entram nos totais principais.
- A amostra de 40 cidadãos é determinística, não probabilística. Endpoints críticos não são uma integral de fome fisiológica contínua. Não houve heap/native allocation profile ou GC forçado.

## Reproduzir e retomar

```sh
npm ci
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/audit/phase08-run.ts --directory artifacts/runs/phase-08/new-audit --population 3000 --days 60 --workload phase06 --seed phase06-endurance-v1 --max-blocks 10
NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/audit/phase08-run.ts --directory artifacts/runs/phase-08/new-audit --resume true --max-blocks 10
node --import tsx tools/audit/phase08-report.ts --directory artifacts/runs/phase-08/new-audit --reports artifacts/runs/phase-08/new-reports
```

Usar uma revisão e configuração estáveis. O runner exige estado diagnóstico e canónico da mesma fronteira. Não continua automaticamente com o ambiente encerrado; `--resume true` é explícito. O ensaio já concluído permanece concluído. Novos resultados devem usar `artifacts/runs`, conservando o arquivo desta fase.

O pacote de auditoria separa resumos, CSV/JSON, erros e JSONL.gz com SHA256. O checkpoint final recuperável é um artefacto separado, para não introduzir cópias de saves gigantescos no changelog. As evidências das fases anteriores permanecem intactas.
