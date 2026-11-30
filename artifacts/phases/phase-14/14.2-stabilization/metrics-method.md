# Medição do ensaio emparelhado

O relatório lê apenas os intervalos de bytes confirmados pelo manifesto e pelos sidecars do runner. Os resultados incompletos permanecem registados e o avaliador só aplica gates a pares com os dois braços completos. As fontes registam a revisão, o fingerprint do runtime e da instrumentação, os hashes por checkpoint e a configuração de cada braço. [Matriz congelada](matrix.json) · [Política aprovada pelo utilizador](../../../../Diretivas%20de%20revis%C3%A3o%20externa%20%28Claude%29)

```sh
node --import tsx tools/audit/phase142-report.ts \
  --matrix artifacts/phases/phase-14/14.2-stabilization/matrix.json \
  --directory /workspace/phase14-runs/14.2/matrix \
  --output /workspace/phase14-runs/14.2/report.json \
  --hourly-output /workspace/phase14-runs/14.2/report-hourly.jsonl
```

Escolher nomes de saída novos em cada invocação. Para um par de auditoria, usar `--control RUN --candidate RUN` em vez da matriz. A opção `--same-policy true` exige igualdade do hash e do tamanho portátil em todas as fronteiras. A opção destina-se a braços com política canónica idêntica, como ensaios sobre neutralidade.

## Numeradores e denominadores

| Indicador | Unidade e janela |
| --- | --- |
| Fome horária | Observações de residentes vivos com fome armazenada ≥90 por residência observada à hora. Cada dia compreende 24 amostras posteriores à fronteira anterior. Região de acordo com a posição observada. |
| Estado terminal | Prevalência e contagem na fronteira de cada dia. Os três gates numéricos históricos comparam as frações exatas `16077/72000`, `18813/72000` e `2655/57720`. |
| Retoma alimentar | Primeiro grupo contíguo de 24 amostras após a primeira incidência da maior prevalência observada. A soma de horas-residente críticas precisa estar estritamente abaixo de 10% do total das horas-residente da janela. Reporta o tempo lógico até concluir a janela. Regiões sem população em qualquer hora da janela não a qualificam. |
| Stock | Quantidades físicas e frescas de alimento com preço listado. A ausência de stock válido usa mercados com negócio ativo, independentemente do horário. São reportados em separado o horário aberto e os lugares cujo lote FEFO mais antigo passa o intervalo mínimo até à refeição. As contagens são amostras horárias, e o acesso individual é medido no diagnóstico próprio. |
| Concentração | Quota das unidades compradas pelos primeiros `ceil(N/10)` compradores dentre `N` residentes vivos e urbanos com compra positiva. Ordenação por unidades adquiridas e, em empate, ID em ordem crescente. Para regiões, agrupar pela posição do retalho. Janelas de compra total, primeiros cinco dias e por dia. |
| Viagens úteis | Uma perna PNS começa no primeiro progresso físico positivo. Uma chegada liga-se exatamente à compra se ator, destino e ID de intenção ou pai coincidirem, entre a chegada e o próximo deslocamento ou 120 minutos. A janela termina no ponto confirmado do ensaio, ou ao fim do quinto dia na comparação histórica. Ligações apenas temporais ficam em coluna própria. Uma compra é útil no encadeamento observado. O consumo não é atribuído a uma compra específica sem identificador de transferência persistente. |
| ARP | Falhas e repetições dos contadores canónicos, reconciliados com o diário aceito. O rácio de revisão divide as falhas de alimentação ligadas univocamente à tentativa de compra pelas chamadas observadas de checkout. A ligação exige o mesmo ator, intenção, minuto, mercado e motivo. A cobertura limita-se às tentativas observadas no checkout. A assinatura de condição guardada é apresentada à parte. |
| Trabalho e obrigações | Horas-amostra em atividade de trabalho, chegadas ligadas a segmentos pagos posteriores, chegadas no prazo após desvio consolidado, saldo e reservas planeadas no último ponto por região. Arrears e estatísticas de propriedade no âmbito da cidade. Estas medidas não cobrem todos os compromissos de trabalho. |
| CPU, RAM e save | Os tempos por turno cobrem os avanços e os máximos horários de RSS e heap podem perder picos. Os recibos de processos incluem CPU, tempos totais, GC, fases medidas e `maxRSS`. A secção `process` soma os tempos dos processos que confirmaram checkpoints e exclui o intervalo entre invocações. Ausência de encerramento de processo mantém cobertura parcial. Contenção do ambiente é limitação de comparação e depende do registo de execução. O manifesto contém tamanho e hash portáteis das fronteiras selecionadas. |

O limite de +10% pede revisão. O relatório mostra a variação de eficiência normalizada, os denominadores e qualquer falta de cobertura. Uma decisão sobre exceção precisa dos indicadores de fome, desperdício, trabalho, obrigações, regiões e estado terminal e de aprovação registada. Um valor ausente é `null` ou `NOT_VERIFIED`. Um zero com observação confirmada mantém o valor zero.
