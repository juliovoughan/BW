# Diagnóstico pré-correção da conclusão de refeições

O ARP e a população marcavam a próxima execução para o mesmo minuto ao iniciar uma refeição de recuperação. No minuto de conclusão, o ARP, com prioridade 65, corria primeiro. O teste `activity.until > now` já era falso e permitia ao ARP substituir a refeição terminada por outra. Quando a população, com prioridade 30, chegava à atividade, encontrava novamente uma refeição a decorrer. Era na conclusão processada pela população que o alimento seria debitado e a fome reduzida.

A reprodução controlada usa uma pessoa com fome 96, três unidades de pão na posse e uma falha observada anteriormente. A refeição começa no minuto 421 e é reiniciada nos minutos 441, 461, 481 e 501. Ao fim de cinco execuções do ARP, a fome continua em 96, o inventário conserva as três unidades e há zero refeições ou recuperações concluídas. As verificações de integridade e conservação passaram.

No checkpoint confirmado de seis dias, 218 dos 276 cidadãos em atividade de refeição tinham alimento na posse e coincidência entre a conclusão da refeição, a próxima decisão populacional e a próxima execução do ARP. Para os mesmos 218 cidadãos, o último registo de atualização populacional tinha pelo menos oito horas. A fome armazenada era de pelo menos 90 em 138 deles. Esta contagem é uma assinatura do conflito no checkpoint. A reprodução num mundo isolado demonstra a sequência causal.

O [JSON](pre-fix-meal-diagnosis.json) contém os instantes, exemplos e identificadores verificados. O [script](pre-fix-meal-diagnosis.mjs) lê apenas os componentes necessários ao diagnóstico do checkpoint, e executa a reprodução em separado. Para repetir a partir de um checkout de `97c073e1ca923d59e8a0ec9b83f0fbd7d9a1f0d4` com as dependências instaladas, executar a partir da raiz desse checkout.

```sh
node --import tsx /caminho/blackwater-engine/artifacts/phases/phase-10/pre-fix-meal-diagnosis.mjs /workspace/blackwater10-runs/stable-phase10-3000-30d 6
```
