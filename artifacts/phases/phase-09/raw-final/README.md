# Registos brutos dos ensaios finais da Fase 09

O [arquivo de observações](endurance-final.zip) contém 199 ficheiros originais dos ensaios de 1.000 habitantes por um dia, 3.000 por 30 dias e 10.000 por um dia. O [índice](index.json) identifica revisão, configuração, data e hash da última fronteira de cada ensaio, diretório de recuperação e SHA-256 de cada ficheiro.

Os registos permitem recalcular os indicadores de cada turno, hora e dia. Incluem o progresso, as tentativas, as medições de memória, a origem das retomas e as saídas dos supervisores. A reconstrução do mundo utiliza o armazenamento de checkpoints existente no diretório de recuperação de cada execução. Os estados internos do observador utilizados para retomar a instrumentação permanecem nesses mesmos diretórios.

Para reproduzir o ZIP e o índice a partir dos diretórios originais, executar na raiz do repositório e escolher um destino novo.

```sh
python3 -B artifacts/phases/phase-09/raw-final/archive.py \
  --source /workspace/blackwater09-runs --output /tmp/blackwater09-evidencias
```

O script volta a abrir o ZIP e compara cada ficheiro descomprimido com o original. Duas execuções independentes produziram o mesmo ZIP e índice neste ambiente. O ZIP ocupa 1.262.671 bytes e o seu SHA-256 é `b2111972933048b183488d518f70ca5eb2ece1eb1932b5785ee6e2f4a59cd069`.
