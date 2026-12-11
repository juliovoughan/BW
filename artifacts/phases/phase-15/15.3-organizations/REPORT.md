# 15.3 · Organizações

Base aprovada `2cbf3a270c72a4ae6ae7f858bcd4beb65a92fdfb`, árvore `74afdb07af785ddca1dc3ab504262246fc95e4dc`. A API headless ativa a extensão por `Simulation.create({ organizations: true })` ou `Simulation.fromSave(save, { organizations: true })`. A opção mantém-se nos saves que já têm `world.organizations`. O workload padrão continua em `phase04`.

## Contrato da cooperativa

`Simulation.organization(command)` submete uma proposta ao resolvedor canónico. Uma fundação cria um ID de organização e uma conta de saldo zero, ambos independentes da conta do fundador. `world.organizations.groups[id]` guarda nome, membros e responsável. As contas e transações ficam em `world.accounts` e `world.transactions`; os bens fungíveis ficam em `world.life.inventories[id]`; as obrigações ficam em `world.life.expenses` como `RecurringExpense`, com a organização como devedora.

| Operação | Autoridade |
| --- | --- |
| `create` | Um adulto urbano disponível cria a cooperativa e assume o cargo inicial. |
| `add-member` | O responsável admite outro adulto urbano. A filiação não cria débitos nem direitos sobre bens pessoais. |
| `leave` | Um membro sai por iniciativa própria. A saída do responsável deixa o cargo vago. |
| `transfer-authority` | O responsável em funções delega para outro membro elegível e disponível. |
| `assume-authority` | Um membro elegível e disponível pode aceitar explicitamente um cargo vago. |
| `contribute-money` | Um membro autoriza uma transferência da sua própria conta para a organização. |
| `store` / `withdraw` | O responsável transfere bens fungíveis não perecíveis entre o seu inventário e o inventário da organização. |
| `register-expense` / `settle-expense` | O responsável regista uma despesa para conta existente e liquida períodos vencidos pela tesouraria. Sem saldo suficiente, a proposta inteira é recusada. |

Uma viagem local suspende o exercício de autoridade enquanto dura. A morte ou partida demográfica retira a filiação e deixa o cargo vago na mesma transação. Quando já não há membros, os bens e as obrigações ficam na organização. Uma troca de responsável só altera a autoridade. A contabilidade, o stock e a obrigação conservam os titulares e os IDs. A engine valida as permissões e os saldos no draft. Os comandos gerais de débito e de stock não dão acesso à tesouraria nem ao compartimento da cooperativa. As despesas da cooperativa são liquidadas por comando explícito, sem agendamento automático.

## Verificação

Linux, Node 24.22.3, npm 11.19.1 e Vitest 3.2.7.

- `npm run typecheck` passou na versão final. `npm test -- tests/phase153-organizations.test.ts` passou 8/8 em 2,76 s, incluindo checkpoint segmentado e recusa atómica da liquidação sem saldo. Sete desses casos também correram na bateria abaixo.
- `npm test -- tests/phase153-organizations.test.ts tests/{demography05,property06,mobility06,phase15-spaces,phase15-spaces-review,phase15-spaces-final,phase11-lot-integrity}.test.ts packages/core/src/{resolver,life-core,persistence}.test.ts packages/simulation/src/economy/economy.test.ts` — 119/119 em 12 ficheiros, 48,50 s antes da adição do caso de checkpoint segmentado.
- Comparação independente com a 15.0 em `phase04` por omissão e `phase13`, seed `phase153-opt-out`, 12 habitantes e 60 minutos. A criação sem opt-in e a recarga dos saves emitidos pela base coincidiram byte a byte em ambos os workloads.
- `node --import tsx tools/audit/phase153-organizations.ts` — um ensaio `phase13`, 300 habitantes × 15 dias, 141,2 s. O cargo mudou no dia 3, nos percursos contínuo e recarregado. O percurso de recarga voltou a carregar após a transferência e coincidiu no dia 4. O save do dia 15 também coincidiu com a sua recarga. Foram verificadas 15 vezes a integridade da simulação e a preservação de 1 000 cêntimos, três unidades de farinha e da obrigação. A autoridade antiga foi recusada sem alterar o save. Os hashes e contagens estão em [evidence.json](evidence.json).

## Pontos de revisão e integração

- Rever em conjunto `organizations.ts`, o draft no resolvedor e as validações do save. Um comando deve provar que o autor pode usar o ativo e que a proposta só altera a organização pretendida. Confirmar ainda que o motor de despesas pessoais continua a tratar apenas os seus próprios pagadores.
- Na 15.1, a filiação e a despensa continuam a pertencer ao agregado e à morada. A filiação numa cooperativa não dá acesso a uma despensa, nem o inverso. Na 15.2, a elegibilidade começa no `Citizen` adulto criado pela transição; a admissão na cooperativa continua explícita. Se as fases forem combinadas, a validação da saída e a vacatura devem usar a mesma vista preparada do resolvedor. A execução conjunta ficou fora da verificação.
- Um serviço futuro da 15.4 pode referenciar o ID persistente da organização e incluir no seu próprio comando a verificação do responsável e a liquidação atómica de efeitos autorizados. O serviço deve guardar as suas próprias condições e recibos. Nesta entrega só existe o contrato de organização e as despesas manuais.
- O primeiro caso cobre bens fungíveis não perecíveis. Títulos imobiliários, objetos únicos, perecíveis, eleições, interface e liquidação automática ficaram fora do escopo. A suíte completa ficou fora do ensaio.
