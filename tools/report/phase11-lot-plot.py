#!/usr/bin/env python3
"""Plot matched, checkpoint-confirmed Phase 11 food and travel results."""

import argparse
import csv
from pathlib import Path

import matplotlib

matplotlib.use('Agg')
matplotlib.rcParams['svg.hashsalt'] = 'blackwater-phase11-food-lots'
import matplotlib.pyplot as plt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--daily', required=True, type=Path)
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    if args.output.exists() or args.output.resolve() == args.daily.resolve():
        raise FileExistsError('Choose a new plot file')
    with args.daily.open(newline='') as source:
        totals = list(csv.DictReader(source))

    figure, axes = plt.subplots(3, 1, figsize=(9, 8), sharex=True, layout='constrained')
    series = [('phase10', 'Fase 10', '#825331'), ('previous', 'Fase 11 anterior', '#595685'),
              ('candidate', 'Fase 11 · complemento', '#207d79')]
    metrics = [('criticalHourlyFraction', 100, 'Fome ≥90 nas observações horárias', '% dos residentes'),
               ('journeysStarted', 1, 'Deslocações aceites acumuladas', 'Pernas'),
               ('expiredUnits', 1, 'Desperdício registado acumulado', 'Unidades')]
    for axis, (field, factor, title, unit) in zip(axes, metrics, strict=True):
        for key, label, color in series:
            rows = [row for row in totals if row['role'] == key and row[field] != '']
            if rows:
                axis.plot([int(row['day']) for row in rows], [float(row[field]) * factor for row in rows],
                          color=color, label=label, marker='o', markersize=3)
        axis.set(title=title, ylabel=unit)
        axis.grid(axis='y', alpha=.22)
    axes[0].legend()
    axes[-1].set_xlabel('Dia lógico confirmado')
    figure.suptitle('Blackwater Bay · Validade e abastecimento', fontweight='bold')
    figure.savefig(args.output, metadata={'Creator': 'Blackwater Engine', 'Date': None})
    plt.close(figure)


if __name__ == '__main__':
    main()
