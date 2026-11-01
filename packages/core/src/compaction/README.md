# Compactação exata dos recibos

`compactSave(snapshot)` transforma uma cópia destacada do save. É uma operação explícita de persistência, sem escrita no mundo em execução, relógio, RNG, scheduler ou Event Bus. A codificação só é aplicada se o JSON completo ficar menor; um resultado sem benefício conserva a representação original.

O desenvolvimento passa de `version: 1` para `version: 2` apenas quando a migração/codificação é pedida. A versão 1 continua legível. `migrateReceiptEncoding` permite uma migração pura sem consolidar dados; saves de versão 2 exigem `receiptArchive` válido. O envelope exterior do save permanece na versão 1.

Os IDs processados são agrupados pelo prefixo anterior ao último `:`. Cada bloco contém um prefixo e sufixos ordenados, sem hashes, aproximações ou filtros probabilísticos. O ID completo pode sempre ser reconstruído. A consulta usa duas pesquisas binárias, sem reconstruir todos os recibos nem criar um cache canónico. Novos recibos continuam a entrar no dicionário normal. Os recibos associados a evidências pendentes permanecem nesse dicionário.

`hasEvidenceReceipt` é a autoridade de deduplicação, considerando ambos os locais. `receiptCount` inclui ambos. A validação rejeita IDs duplicados entre locais, prefixos ou sufixos fora de ordem, prefixos ambíguos, contagens incorretas e versões incompatíveis. Os cursores e contadores de progresso não são reiniciados.

`expandSaveReceipts` reconstrói uma representação canónica da versão 1, útil para auditoria e comparação das consequências futuras. Compactar duas vezes não deve alterar o estado já consolidado.

## Auditoria do que é conservado

| Dados | Decisão nesta fase |
| --- | --- |
| XP, datas de aprendizagem e desuso | Preservados integralmente |
| Personalidade, dias de apoio/contradição e proveniência | Preservados integralmente |
| Reputação coletiva e dias de recuperação | Preservados integralmente |
| Evidências pendentes e respetivos IDs | Preservados integralmente |
| Recibos já processados | Codificação exata e reversível |
| Ações, planos, relações, conhecimentos e memórias | Preservados integralmente |
| Transações financeiras e eventos narrativos | Preservados integralmente |
| Tarefas pendentes e barreiras concluídas do scheduler | Preservadas integralmente |
| Índices de runtime | Continuam reconstruíveis pelos motores |

Não há apagamento automático de história financeira, memórias ou factos. Eliminar esses dados exigiria comprovar que não são usados por obrigações futuras, auditoria, objetivos ou outras referências. A redução do número lógico de recibos também não foi implementada: a operação reduz a repetição de texto, mantendo uma prova exata para todos os IDs antigos.

## Medir

```sh
npx tsx tools/benchmark/compaction.ts --population 300 --minutes 11520 --runs 5 --workload phase03
npx tsx tools/benchmark/compaction.ts --input artifacts/cidade.save.json --future-minutes 1440 --runs 5
```

A ferramenta aquece a serialização/carregamento, mede cinco repetições por padrão e compara a continuação real de um mundo compactado com a de um mundo sem compactação. Regista os casos desfavoráveis, tamanho, custo total, serialização, carregamento e heap do processo. O heap não representa memória isolada de um save e a operação exige memória temporária para a cópia e os IDs agrupados.
