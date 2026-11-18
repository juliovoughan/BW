# Fase 09 — comparação dos 30 dias com a correção

A execução corrigida completou os **30 dias com 3.000 habitantes iniciais**. Às 7h do último dia, havia **627 residentes com fome ≥90 entre 2.979** (21,05%), contra **2.041 entre 2.999** (68,06%) na Fase 09 original. Ao somar as 720 horas comparáveis e usar a população residente de cada observação como denominador, a proporção passou de **13,78% para 8,89%**. A correção teve benefício agregado neste cenário, com resultados piores em parte da série e 627 residentes ainda em fome crítica no último checkpoint. [Dados comparados](corrected-comparison.json) · [Manifesto final](corrected/progress.json) · [Leitura integral do checkpoint](corrected-readback.json)

| Indicador | Fase 09 original | Fase 09 corrigida |
| --- | ---: | ---: |
| Residentes com fome ≥90 no dia 30 às 7h | 2.041 / 2.999 | 627 / 2.979 |
| Fome média no dia 30 às 7h | 89,79 | 79,11 |
| Observações de fome ≥90 / observações de residentes nas 720 horas | 291.081 / 2.112.323 | 187.079 / 2.105.559 |
| Fome média ponderada pelos residentes nas 720 horas | 65,69 | 62,28 |
| Unidades alimentares consumidas em 30 dias | 162.723 | 168.673 |
| Unidades alimentares produzidas em 30 dias | 164.622 | 167.230 |
| Unidades consumidas entre as 17h e as 21h ao longo dos 30 dias | 16.584 | 29.112 |
| Unidades consumidas entre as 17h e as 21h no último dia | 170 | 1.115 |
| Unidades consumidas depois das 21h até às 7h finais | 0 | 0 |

O consumo canónico aumentou em **5.950 unidades** (+3,66%). Na tarde do último dia, a diferença foi de 945 unidades. O total da janela das 7h às 9h desse dia passou de 2.883 para 2.285 unidades e, das 11h às 13h, de 2.003 para 666. A distribuição deslocou-se para mais perto do fecho, mesmo com o horário original de venda. Os limites são os instantes das amostras horárias. A janela 17–21h inclui a última hora que termina às 21h.

A proporção de residentes com fome ≥90 foi **inferior em 319 horas**, igual em 79 e superior em 322. As horas de melhoria tiveram uma diferença combinada maior. A série inclui dias desfavoráveis. Às 7h do dia 4, a contagem subiu de 644 para 765. No dia 5 caiu de 1.407 para 899 e no dia 6 voltou a subir, de 1.175 para 1.427. São duas trajetórias de uma seed. As diferenças posteriores incluem as consequências acumuladas da mudança no comportamento e na economia da cidade. [Série completa de 31 checkpoints e 720 amostras](corrected-comparison.json)

## Custo e novas tentativas

O observador registou **156.488 → 325.083 notificações de falha em rotinas de refeição**. A autorização para voltar a tentar quando a causa é desconhecida também deixa passar tentativas que fracassam. O contador canónico de falhas do ARP, que agrega vários tipos de ação, passou de **158.778 para 328.041**. O contador de tentativas impedidas passou de **460.128 para 196.747**, e os comandos de deslocação passaram de **267.452 para 186.473**. A contagem de notificações do observador é heurística e pode incluir atribuição ambígua. Para consumos efetivos, a tabela usa o contador canónico. [Contadores e limites](corrected-comparison.json) · [Reprodução do ciclo de deslocações](travel-trace/README.md)

| Custo de execução observado | Original | Corrigida |
| --- | ---: | ---: |
| CPU nos 720 turnos confirmados | 97,00 min | 81,37 min |
| Tempo de parede somado desses turnos | 93,08 min | 82,51 min |
| Pico RSS das tentativas com relatório de fecho | 3,14 GiB | 2,48 GiB |
| Tamanho portátil do checkpoint final | 234.013.691 B | 228.785.971 B |

Os valores descrevem estes ensaios. As execuções ocorreram em épocas e condições de concorrência diferentes. A amostra de atores rastreados caiu de 20 para 10, embora as contagens de fome cubram todos os residentes. A primeira tentativa corrigida chegou ao dia 4 e ficou sem relatório de fecho. Os turnos desse trecho pertencem ao progresso confirmado e entram nos totais de CPU e de parede dos turnos. O pico RSS da tabela considera apenas processos com relatório de fecho. O tempo de parede ignora as pausas entre as invocações. [Configuração da observação](corrected/audit09-config.json) · [Retoma](corrected-resume.json) · [Controlador](corrected/completion-controller.json)

## Reprodução

O cenário, a seed, o SHA-256 inicial, o limite do heap e os instrumentos principais coincidem. O runtime original tem SHA-256 `be00288d9ecbd5f8369964cc1385f439b2ec503a4e817641f1f452d9bb2808cd`. A execução corrigida iniciou-se com o patch aplicado sobre o commit `278bb66`. O commit posterior `6c952d6` gravou o mesmo conteúdo, com a assinatura do runtime `db21e8b04f19df933f1f9d6f304b8a1d713e029214437fa920411508ccbe2358`. A análise acompanha apenas os checkpoints confirmados pela cadeia do manifesto. [Confirmação da fonte](source-confirmation.json) · [Patch](funded-meal-retry.patch)

A partir da raiz do repositório, gerar a comparação num ficheiro novo.

```sh
python3 -B artifacts/followups/food09/corrected/compare.py \
  --original /workspace/blackwater09-runs/main-3000-final-30d \
  --corrected /workspace/blackwater09-runs/food09-corrected-3000-30d \
  --output /tmp/blackwater-food09-comparison.json
```
