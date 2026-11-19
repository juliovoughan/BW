#!/usr/bin/env python3
"""Plot confirmed, aligned monthly snapshots from the Phase10 report."""
import argparse
import csv
import json
from pathlib import Path

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    directory = args.directory
    runs = {r['runId']: r for r in json.loads((directory / 'endurance.json').read_text())['runs']}
    pair = next(p for p in json.loads((directory / 'comparison.json').read_text())
                if runs[p['predictiveRun']]['population'] == 3000)
    prediction, control = pair['predictiveRun'], pair['baselineRun']
    with (directory / 'hourly-hunger.csv').open(newline='') as stream:
        rows = [r for r in csv.DictReader(stream) if r['runId'] in (prediction, control)]
    start = runs[prediction]['startTime']
    hours = sorted(set(int(r['at']) for r in rows if r['runId'] == prediction)
                   & set(int(r['at']) for r in rows if r['runId'] == control))
    assert hours and hours[0] == start
    aligned = {run: {} for run in (control, prediction)}
    for row in rows:
        aligned[row['runId']][int(row['at'])] = row
    fig, axes = plt.subplots(3, 1, figsize=(11, 9), layout='constrained')
    for run, label, colour in ((control, 'Fase 09 corrigida', '#835326'), (prediction, 'Fase 10', '#207d79')):
        sample = aligned[run]
        mornings = [hour for hour in hours if (hour - start) % 1440 == 0]
        axes[0].plot([(hour - start) / 1440 for hour in mornings],
                     [100 * float(sample[hour]['hungerAtLeast90']) / int(sample[hour]['residents']) for hour in mornings],
                     label=label, color=colour, marker='o', markersize=2)
        profile = [[sample[hour] for hour in hours[1:] if hour % 1440 == minute] for minute in range(0, 1440, 60)]
        axes[1].plot(range(24), [sum(float(r['meanHunger']) * int(r['residents']) for r in group) /
                                 sum(int(r['residents']) for r in group) if group else float('nan') for group in profile],
                     label=label, color=colour)
        axes[2].plot(range(24), [sum(int(r['foodUnitsConsumed']) for r in group) /
                                 len(group) if group else float('nan') for group in profile],
                     label=label, color=colour)
    axes[0].set(xlabel='Dia completo', ylabel='Residentes (%)', title='Fome ≥90 no checkpoint das 7h')
    axes[1].set(ylabel='Fome média (0–100)', title='Fome observada por hora do relógio')
    axes[2].set(xlabel='Hora na cidade', ylabel='Unidades por intervalo', title='Consumo médio por hora, a terminar na hora indicada')
    for index, axis in enumerate(axes):
        axis.grid(axis='y', alpha=.2)
        if index:
            axis.set_xticks(range(0, 24, 2))
            axis.axvspan(0, 7, alpha=.08, color='#465671')
            axis.axvspan(21, 23, alpha=.08, color='#465671')
    axes[0].legend()
    fig.suptitle(f'Blackwater · 3.000 habitantes iniciais · {len(hours)-1} intervalos horários em comum',
                 fontweight='bold')
    fig.savefig(args.output, metadata={'Creator': 'Blackwater Engine'})
    plt.close(fig)


if __name__ == '__main__':
    main()
