# Cenários económicos e medições da Fase 05

Os números desta página pertencem à entrega inicial da Fase 05. O complemento tem resultados próprios em BENCHMARKS.md e docs/PHASE05_COMPLETION.md; as evidências originais não foram alteradas.

As ferramentas desta fase executam o runtime real, com workload explícito. Nenhum resultado favorável é presumido a partir do nome de um cenário. Os relatórios separam invariantes comprovados de observações económicas; recuperação, investimento, inflação, falência ou migração são contadores e curvas efetivamente produzidos.

```sh
npm run test:phase05-scenarios -- --scenarios A,B,C,D,E,F --output artifacts/novos-cenarios.json
npm run benchmark:phase05 -- --baseline-root /tmp/blackwater-phase05-reference --populations 100,300,1000,3000,10000 --repetitions 5 --warmups 1 --output artifacts/novos-benchmarks.json
npm run test:phase05-endurance -- --population 3000 --days 30 --checkpoint-format segmented --output artifacts/nova-resistencia.json
```

Novas execuções devem escrever fora dos diretórios de fases já registadas. A referência de comparação precisa de ser uma cópia congelada da Fase 04 com as mesmas dependências instaladas. A ferramenta copia somente os dois ficheiros do harness de medição para a referência e executa cada amostra num processo separado; os módulos da engine da referência permanecem intactos. Arquivos sem Git continuam utilizáveis, identificando metadados indisponíveis como `null`.

## Condições iniciais reutilizáveis

| ID | Condição | O que observar |
| --- | --- | --- |
| A | 600 adultos, produtividade inicial por equipamento mais baixa, capital e insumos finitos disponíveis | Investimento, prazo, capacidade, contratação, preços e disponibilidade alimentar |
| B | Caixa empresarial e alimento de retalho inicialmente alocados ao exterior; rotas indisponíveis por 30 dias | Fome, incumprimento, encerramento, perda de emprego e deslocação possível ou bloqueada por recursos |
| C | Necessidade alimentar inicial elevada, seguida de saciedade possível, com capacidade inicial limitada | Exposição a expansão excessiva, procura/preços após o pico, produção, margens e perdas |
| D | Trabalhadores existentes consentem em sair e pagam a mudança, libertando empregos/habitação | Perda simultânea de consumidores e trabalho; eventual resposta de contratação |
| E | Encomenda de farinha reservada e paga, seguida de tempestade e bloqueio de dois dias | Carga e pagamento preservados, atrasos, chegada posterior e reação dos mercados |
| F | 100 adultos e capacidade compatível com procura, recursos iniciais finitos | Estabilidade observada, consumo, preços e ausência de crise por atualização incorreta |

A configuração inicial é aplicada a uma cópia destacada antes do percurso medido. As restrições de B transferem recursos existentes para a contraparte exterior, sem os destruir; os comandos de preparação ficam descritos no relatório. D usa a API de migração com consentimento, sem afirmar que todos esses trabalhadores escolheram autonomamente sair. E usa as APIs reais de encomenda, clima e encerramento de rota. Depois da preparação, a ferramenta apenas avança o relógio e consulta os resultados.

O cenário C representa uma exposição a necessidade inicialmente alta; não é uma prova automática de ciclo empresarial completo. A classificação desse requisito depende das curvas medidas. Os testes focados dos motores verificam pré-requisitos, custos, prazos e rejeição de efeitos duplicados; os cenários acrescentam contexto e integração.

O sucesso do comando A–F significa que conservação, integridade e ausência de erros do bus passaram. Não existe uma assertion específica de recuperação em A, declínio em B, ciclo em C ou estabilidade em F. D também não é uma comparação causal pareada: uma possível piora deve ser investigada contra uma execução equivalente sem partida. E observa as encomendas, mas esse harness não exige especificamente a chegada final da encomenda original; o ensaio adicional arquivado abaixo verifica essa encomenda, a continuidade e a rejeição de duplicação. Não se deve transformar esses limites em requisitos supostamente aprovados pelo simples código de saída zero.

As amostras diárias ocorrem às 07:00 lógicas. Menor número absoluto de cidadãos famintos pode resultar de emigração ou preceder uma refeição. Interpretar fome em conjunto com residentes, partidas, capacidade, produção, stock e compras possíveis. O diagnóstico `economy-diagnostics.ts --followup-hours 24` acrescenta observações horárias; não constitui uma prova universal de equilíbrio.

## Resultados económicos arquivados

A interpretação verificável está em [economic-observations.json](../artifacts/phases/phase-05/economic-observations.json), derivada dos relatórios originais sem nova execução. A fonte congelada é `00e0d66af5b8b39b6e01dd7945b04282bd73330d`, versão da aplicação `0.1.0`, workload `phase05`. A–F usam respetivamente as seeds `phase05-scenario-A-v1` a `phase05-scenario-F-v1`; os seus invariantes passaram. Os resultados económicos seguintes são observações dessas seeds e intervalos.

| Caso | População inicial / duração | Resultado observado | Limite da conclusão |
| --- | --- | --- | --- |
| A | 600 / 14 dias | 10 expansões concluídas, uma contratação e 111 dispensas; 600 residentes, 1759 pães no retalho e 140 com fome ≥90 no final | Investimento observado; recuperação plena não demonstrada |
| B | 100 / 18 dias | Cinco encerramentos, 100 partidas, produção zero; residentes e fome chegam a zero na amostra do dia 13 | Fome final zero resulta da ausência de residentes; não é recuperação |
| C | 600 / 14 dias | 10 expansões concluídas, zero encerramentos e 409 com fome ≥90 no final | A exposição inicial a procura elevada não demonstra um ciclo empresarial completo |
| D | 300 / 7 dias | 23 trabalhadores saem por API na preparação; permanecem 277 residentes, produção acumulada de 3038 e fome ≥90 em 85 no final | Sem controlo pareado, esta execução não atribui causalidade à partida |
| E | 100 / 7 dias | 11 entregas, um atraso e 100 residentes no final; o ensaio adicional acompanha a encomenda original | Entregas agregadas do A–F não identificam por si a encomenda inicial |
| F | 100 / 14 dias | Zero encerramentos e partidas, 60 dispensas, seis empregos e 19 com fome ≥90 no final; cinco negócios com prejuízo em algum período retido | Ausência de encerramentos não demonstra equilíbrio permanente ou rentabilidade |

O mecanismo contraproducente de D tem cobertura separada no teste `can lose essential productive labor and worsen food availability despite fewer consumers` de [demography05.test.ts](../tests/demography05.test.ts), aprovado no [vitest.json arquivado](../artifacts/phases/phase-05/vitest.json). Com dois NPC, seed `essential-worker-departure` e quatro dias, compara o mesmo snapshot com e sem partida do trabalhador essencial: menos residentes coexistem com menor produção e maior fome do cidadão restante. Esse resultado focado não substitui o controlo que falta ao cenário D.

O [ensaio adicional E](../artifacts/phases/phase-05/logistics-scenario-E.json), versão `E-real-delayed-order-continuity-v1` e seed `phase05-scenario-E-v1`, verifica `freight:1`: as 16 unidades de farinha mantêm quantidade, preço unitário de 50 cêntimos e tarifa de 177 cêntimos; a ETA passa de 520 para 3300, com atraso de 2780 minutos lógicos, e a entrega ocorre em 3300. A restauração de `snapshot()` por `Simulation.fromSave()` durante o atraso mantém o estado futuro completo, incluindo RNG e scheduler, após sete dias. Uma segunda entrega é rejeitada sem alteração do estado. Este ensaio não exercita escrita/leitura em disco.

O [diagnóstico horário](../artifacts/phases/phase-05/economic-hourly-3000.json), versão `2`, seed `phase04-endurance-v1` e workload `phase05`, é um mundo independente: dez dias com amostras diárias seguidos de 24 amostras horárias. Na janela horária permanecem 2968 residentes; o pão agregado varia entre 798 e 4827, sem amostra com todas as lojas vazias, mas há rotura local às 08:00 (407 residentes) e 10:00 (17). A fome ≥90 varia entre zero e 1931; há impossibilidade de compra por fecho dos mercados nas quatro amostras das 03:00 às 06:00. No pico das 07:00 seguintes, os 1931 podem comprar naquele instante, o que não significa refeição concluída. Antes dessa janela, às 07:00 dos dias 5 e 6, todas as lojas estavam sem pão. Nenhuma observação às 07:00 descreve o dia inteiro; a amostragem não exclui picos ou roturas entre observações.

## CPU, memória e persistência

`phase05-worker.ts` regista avanços, CPU, passos p95/máximo, snapshot, serialização, parse/validação, restauração operacional, memória e GC. O tempo de simulação soma os avanços síncronos. O tempo de parede inclui cedências entre passos para observar GC. Heap, memória externa e ArrayBuffers são amostras nos limites das operações, que podem perder picos transitórios síncronos; o máximo RSS do sistema operativo é registado separadamente.

Cada amostra aquece um mundo separado de 100 cidadãos por 240 minutos lógicos; aquecimentos adicionais e todas as medições são conservados. A ordem das variantes roda a cada repetição. Workload `phase04` da referência e atual exige hashes iniciais e finais exatos iguais; workload `phase05` tem alterações intencionais de regras e é apresentado numa série própria. Fingerprints dos ficheiros operacionais detetam alterações durante a amostra ou entre processos; metadados incluem commit e estado sujo dos caminhos relevantes.

A resistência executa três processos: percurso contínuo, prefixo até ao checkpoint e continuação restaurada. O processo do prefixo termina antes da carga; não fica outro mundo completo intencionalmente retido. O formato segmentado usa o `CheckpointStore` operacional e restauração com ownership; o formato JSON opcional usa a escrita em fluxo já implementada. O diretório temporário do checkpoint aparece no relatório e pode ser substituído por `--checkpoint CAMINHO`. Não se arquivam automaticamente todos os blobs de saves extensos junto das evidências textuais.

A restauração segmentada reconstrói o mundo operacional completo: não se declara simulação seletiva por páginas. O caso de um dia carrega ao fim desse dia; continuidade futura após carga exige os casos com vários dias. Hashes incluem todo o mundo, RNG e scheduler, normalizando apenas a representação reversível dos recibos. Não se força GC nem se aumenta o heap Node para aprovar os cenários.
