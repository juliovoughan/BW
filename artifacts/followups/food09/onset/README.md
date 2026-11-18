# Comparação causal no início da divergência

O ensaio parte do checkpoint da Fase 09 aos 3.300 minutos lógicos, no fim do dia 2. Cada processo simula 4.320 minutos até ao fim do dia 5. O controlo usa as regras arquivadas da Fase 09. Duas intervenções independentes permitem medir o efeito de desligar todo o ARP e o de ignorar apenas o veto da refeição de rotina. O segundo caso mantém o registo de falhas, a escolha e execução de rotas de recuperação e o veto de viagem.

O conjunto de três execuções usa o mesmo checkpoint de entrada. O digest integral é verificado antes de ativar a variante. O controlo e o bypass exigem também que a ativação preserve esse digest. Cada hora verifica a conservação e regista população, fome e consumo. A última fronteira tem ainda validação integral. O controlo é comparado ao hash do dia 5 selado no relatório da Fase 09. A comparação de fome usa as 72 amostras horárias seguintes à fronteira inicial. Cada amostra conta residentes presentes nesse instante.

O arquivo conserva comandos, resultados hora a hora e os patches do driver e da intervenção. O bypass avalia a guarda e deixa o respetivo contador em execução para conservar a instrumentação. Esse contador mede avaliações da guarda e não prova que a tentativa tenha sido impedida. Os tempos de parede resultam de uma máquina com outros ensaios em execução. A desativação completa mede também a suspensão das tarefas e ações do ARP, sob as condições persistidas no dia 2.

Para reproduzir, preparar um worktree isolado do commit `278bb66` com as dependências instaladas. Usar um novo diretório de saída e copiar `guard.patch` para lá. Aplicar `driver.patch` ao worktree antes do comando. A primeira execução mantém os ficheiros de resultado mesmo se interrompida.

```sh
bash run.sh CAMINHO_WORKTREE CAMINHO_SAIDA CAMINHO_ENSAIO_ORIGINAL
```

Com os três relatórios no diretório deste README, executar `python3 -B compare.py` no repositório para recalcular os totais e conferir a fronteira de controlo. Os replays são de leitura do ensaio original.

## Resultados

As três variantes terminaram com código de saída 0, conservação verificada em 72 avanços horários e validação integral no fecho. O checkpoint original do dia 2 tinha 35.288.321 bytes e o SHA-256 `190e5badd5d47ae260d902fa4504a8a4ddda4207e9d1f02ff13a43267c23db68`. O controlo reproduziu os 62.890.623 bytes e o SHA-256 `fb4b7f05af40a6b4f91fba804b5163ec18b26fbfa3f9bfef0b0c25f96445a6ab` da fronteira selada do dia 5. [Comparação validada](comparison.json)

| Variante | Fome ≥90 às 07h do dia 4 | Fome ≥90 às 07h do dia 5 | Proporção crítica nas 72 amostras | Unidades consumidas em 72h | Tentativas de refeição falhadas |
| --- | ---: | ---: | ---: | ---: | ---: |
| Controlo da Fase 09 | 644 | 1.407 | 19,09% | 14.702 | 17.856 |
| ARP desligado | 784 | 918 | 18,08% | 15.341 | 55.638 |
| Só o veto da refeição removido | 769 | 901 | 17,91% | 15.341 | 54.584 |

**O veto de refeição contribuiu causalmente para o agravamento inicial.** Retirar só esse veto permitiu consumir mais 639 unidades e reduziu em 506 a contagem de fome crítica no dia 5. Desligar o ARP inteiro teve um efeito semelhante nesta janela. A diferença a favor das intervenções concentrou-se depois do checkpoint da manhã do dia 4, quando ambas as intervenções tinham mais residentes em situação crítica. Ao longo das 72 horas amostradas, retirar o veto teve uma proporção crítica menor em 24 horas, maior em 16 e igual em 32.

A retirada generalizada do veto triplicou as tentativas falhadas. O bypass é uma intervenção de diagnóstico. A correção aplicada à engine permite a nova tentativa com saldo após uma falha de causa desconhecida. No último dia da trajetória original, tanto o bypass como essa correção deixaram a contagem final de fome crítica em 2.041, com o mesmo consumo do controlo. Assim, a experiência do início comprova uma contribuição do veto nos dias 2 a 5. A origem e a evolução da fome ao longo de todos os 30 dias exigem a comparação prolongada e a análise da disponibilidade nas horas de procura. [Replay do último dia](../diagnosis.md)
