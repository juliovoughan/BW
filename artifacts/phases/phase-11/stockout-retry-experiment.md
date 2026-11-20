# Ensaio isolado de reteste após falta de stock

Este diagnóstico começou e terminou antes do pedido de auditoria de viagens. A variante correu numa worktree separada a partir do checkpoint confirmado do dia 7. Conservaram-se as condições do cenário e verificaram-se os mesmos 86.280.914 bytes e o hash `e21a3f5aa39cabcca639a36a0e8329665d892b07560221af268dda1e0105822b` na origem. A única alteração de runtime nesse ensaio experimental permite uma nova tentativa na mesma loja conhecida quando o cidadão tem fome ≥90, a última falha foi por falta de stock, a loja anuncia estar aberta e já decorreu meia janela comercial desde a falha. Para as lojas 07h–21h a janela usada resultou em sete horas. A compra continuou sujeita ao stock físico e ao orçamento no balcão. [Patch isolado](stockout-retry-experiment.patch)

| Da abertura do dia 7 à abertura do dia 8 | Fase 11 validada | Variante |
| --- | ---: | ---: |
| Observações horárias em fome ≥90 | 4.850 / 71.600 | 3.697 / 71.600 |
| Observações em fome ≥90 em Wetland | 3.792 | 2.370 |
| Fome ≥90 às 7h finais | 161 / 2.968 | 178 / 2.968 |
| Refeições | 6.324 | 6.437 |
| Vendas de retalho | 5.890 | 6.026 |
| Pernas confirmadas no ledger de mobilidade | 12.800 | 13.285 |
| Falhas ARP | 1.849 | 1.854 |

O reteste antecipado reduziu a incidência horária nesse trecho de 6,77% para 5,16% e acrescentou 485 pernas confirmadas (+3,8%). Às 7h finais havia mais 17 pessoas em fome crítica. O efeito é local a um dia da mesma trajetória. A variante ficou fora do runtime por apresentar resultados mistos. Os testes de integridade, conservação e Event Bus passaram no fim do replay. A presença de outros processos impede usar o tempo desta experiência como medição de desempenho. [Log e hashes da variante](stockout-retry-experiment.json) · [Controlo confirmado](measurements/hourly-hunger.csv) · [Ledger de controlo](measurements/economy.json)

Pode-se reproduzir aplicando apenas o patch numa worktree de `9b1f3f4` e executando o replay de diagnóstico. O diretório de origem permanece só para leitura.

```sh
NODE_OPTIONS=--max-old-space-size=5120 node --import tsx tools/audit/phase11-volume-replay.mts \
  /workspace/blackwater11-runs/phase11-guarded-3000-30d 7 1
```
