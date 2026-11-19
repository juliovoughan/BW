#!/usr/bin/env python3
"""Plot matched hunger, journey and waste checkpoints from a Phase11 report."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--population', type=int, default=3000)
    args = parser.parse_args()

    def load(name):
        return json.loads((args.directory / f'{name}.json').read_text())

    runs = load('endurance')['runs']
    populations = {run['runId']: run['population'] for run in runs}
    pairs = [p for p in load('hunger')['comparisons'] if populations[p['predictiveRun']] == args.population]
    if not pairs:
        raise ValueError('No confirmed A/B pair for the selected population')
    pair = max(pairs, key=lambda p: p['matchingConfirmedHours'])
    control, candidate = pair['baselineRun'], pair['predictiveRun']
    economy = {r['runId']: r['days'] for r in load('economy')}
    waste = next(r['days'] for r in load('perishability') if r['runId'] == candidate)
    days = pair['matchingConfirmedHours'] / 24
    figure, axes = plt.subplots(3, 1, figsize=(9, 8), layout='constrained', sharex=True)
    for run, label, color in ((control, 'Fase 10', '#835326'), (candidate, 'Fase 11', '#207d79')):
        points = [p for p in economy[run] if p['day'] <= days]
        x = [p['day'] for p in points]
        axes[0].plot(x, [100 * p['metrics']['needs']['hungerAtLeast90'] / max(1, p['metrics']['residents']) for p in points],
                     label=label, color=color, marker='o', markersize=3)
        axes[1].plot(x, [p['mobility']['journeysStarted'] if p['mobility'] else float('nan') for p in points],
                     label=label, color=color, marker='o', markersize=3)
    observed_waste = [p for p in waste if p['day'] <= days and p['cumulative']]
    axes[2].plot([p['day'] for p in observed_waste], [p['cumulative']['expiredUnits'] for p in observed_waste],
                 color='#963b4d', marker='o', markersize=3)
    axes[0].set(ylabel='Residentes (%)', title='Fome ≥90 às 7h')
    axes[1].set(ylabel='Pernas de viagem', title='Viagens pessoais acumuladas')
    axes[2].set(xlabel='Dia lógico confirmado', ylabel='Unidades', title='Alimento expirado acumulado na Fase 11')
    axes[0].legend()
    for axis in axes:
        axis.grid(axis='y', alpha=.22)
    figure.suptitle(f'Blackwater · {args.population:,} habitantes iniciais · {int(days)} dias comparáveis'.replace(',', '.'), fontweight='bold')
    figure.savefig(args.output, metadata={'Creator': 'Blackwater Engine'})
    plt.close(figure)


if __name__ == '__main__':
    main()
