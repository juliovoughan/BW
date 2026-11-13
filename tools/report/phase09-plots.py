#!/usr/bin/env python3
"""Standalone SVGs of one confirmed trajectory; no simulation or graphics dependencies."""
import argparse
import hashlib
import html
import json
import math
from pathlib import Path


def plot(rows, run, source_hash):
    width, height, left, right = 1100, 1510, 105, 1060
    span = max(1, max(row['day'] for row in rows))
    x = lambda day: left + (right - left) * day / span
    resets = sorted({(window['from'] - run['startTime']) / 1440 for window in run['admittedAttempts'].values() if not window['includeStart']})
    text = lambda xx, yy, value, size=14, color='#23313b': f'<text x="{xx:.2f}" y="{yy:.2f}" font-size="{size}" fill="{color}">{html.escape(str(value))}</text>'
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" font-family="DejaVu Sans, sans-serif">',
           '<rect width="1100" height="1510" fill="#fafafa"/>',
           f'<desc>Daily report SHA256 {source_hash}. One confirmed trajectory. No confidence intervals or pooling. Dashed markers use actual attempt load times.</desc>',
           text(35, 35, f"Blackwater · Fase 09 · {run['population']} cidadãos · {run['completedDays']}/{run['targetDays']:g} dias", 24),
           text(35, 61, f"{run['status']} · seed {run['config'].get('seed', 'não medida')} · workload {run['config'].get('workload', 'não medido')}", 14),
           text(35, 85, f"Uma trajetória; sem IC · runtime {run['source'].get('runtimeSha256', 'não medido')[:12]} · commit {str(run['source'].get('commit', 'não medido'))[:8]}", 13)]
    panels = [
        ('Fome média armazenada · escala 0–100', [('meanHunger', 'Fome média', 1)], 100),
        ('Residentes com fome ≥90 · contagem na fronteira', [('hungerAtLeast90', 'Fome ≥90', 1)], max(row.get('residents') or 0 for row in rows)),
        ('CPU instrumentada por janela diária · segundos (componentes apresentados separadamente)', [('cpuAdvanceMs', 'Avanço', 1000), ('cpuCheckpointMs', 'Checkpoint', 1000), ('cpuExportMs', 'Exportação/hash', 1000)], None),
        ('RSS · MiB · pico amostrado da janela e máximo lifetime do processo', [('sampledPeakRss', 'Amostragem diária', 1048576), ('lifetimeMaxRss', 'Lifetime do processo', 1048576)], None),
        ('Save portátil canónico · MiB · não representa ocupação física total do store', [('portableBytes', 'Save completo', 1048576)], None),
    ]
    colors = ['#176b8d', '#b44d12', '#5d478e']
    for index, (title, series, fixed_max) in enumerate(panels):
        top, bottom = 135 + index * 245, 310 + index * 245
        values = [row.get(key) / divisor for row in rows for key, _, divisor in series if isinstance(row.get(key), (int, float)) and math.isfinite(row[key])]
        limit = max(1, fixed_max if fixed_max is not None else max(values, default=1) * 1.08)
        y = lambda value: bottom - (bottom - top) * value / limit
        out.append(text(35, top - 20, title, 16))
        for tick in range(5):
            yy = y(limit * tick / 4)
            out.extend([f'<line x1="{left}" x2="{right}" y1="{yy:.2f}" y2="{yy:.2f}" stroke="#dde4e8"/>', text(35, yy + 4, f'{limit * tick / 4:.1f}', 12)])
        for day in sorted(set([0, span, *range(0, math.floor(span) + 1, max(1, math.ceil(span / 10)))])):
            out.append(text(x(day) - 5, bottom + 20, f'{day:g}', 12))
        for day in resets:
            out.append(f'<line x1="{x(day):.2f}" x2="{x(day):.2f}" y1="{top}" y2="{bottom}" stroke="#647984" stroke-dasharray="4 5"/>')
        for series_index, (key, label, divisor) in enumerate(series):
            points = [(x(row['day']), y(row[key] / divisor)) for row in rows if isinstance(row.get(key), (int, float)) and math.isfinite(row[key])]
            color = colors[series_index]
            out.append(f'<polyline points="{" ".join(f"{xx:.2f},{yy:.2f}" for xx, yy in points)}" fill="none" stroke="{color}" stroke-width="2.4"/>')
            out.extend(f'<circle cx="{xx:.2f}" cy="{yy:.2f}" r="3" fill="{color}"/>' for xx, yy in points)
            out.append(text(left + series_index * 250, bottom + 42, label, 13, color))
    out.extend([text(35, 1400, 'Linha vertical tracejada: novo processo/retoma no instante lógico registado. O máximo lifetime pode reiniciar.', 13),
                text(35, 1425, 'Dia 0 conserva a persistência inicial. CPU não medida é omitida; relógios inclusivos não se somam como CPU exclusiva.', 13),
                text(35, 1450, 'Amostragem pode perder picos síncronos. Contagens de fome são endpoints e não duração fisiológica contínua.', 13),
                text(35, 1475, f"Fonte: daily-metrics.json SHA256 {source_hash[:24]}… · run {run['runId']}", 12), '</svg>'])
    return '\n'.join(out) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--directory', required=True, help='Directory containing derived daily-metrics.json and endurance.json')
    parser.add_argument('--output-directory', required=True)
    parser.add_argument('--run-id')
    args = parser.parse_args()
    directory, output = Path(args.directory).resolve(), Path(args.output_directory).resolve()
    if any(parent.name in {f'phase-{n:02d}' for n in range(1, 9)} for parent in [output, *output.parents]):
        raise ValueError('Do not overwrite historical phase evidence')
    raw = (directory / 'daily-metrics.json').read_bytes()
    rows, runs = json.loads(raw)['rows'], json.loads((directory / 'endurance.json').read_text())['runs']
    selected = [run for run in runs if args.run_id is None or run['runId'] == args.run_id]
    if not selected:
        raise ValueError('No matching run')
    output.mkdir(parents=True, exist_ok=True)
    for run in selected:
        trajectory = sorted([row for row in rows if row['runId'] == run['runId']], key=lambda row: row['day'])
        if not trajectory or len({row['day'] for row in trajectory}) != len(trajectory):
            raise ValueError('Empty or duplicate trajectory days')
        filename = ''.join(c for c in run['runId'] if c.isalnum() or c in '-_')[:48]
        path = output / f"trajectory-{run['population']}-{filename}.svg"
        if path.is_symlink():
            raise ValueError('A plot destination must not be a symbolic link')
        path.write_text(plot(trajectory, run, hashlib.sha256(raw).hexdigest()))
        print(json.dumps({'status': 'GENERATED', 'output': str(path), 'days': run['completedDays']}))


if __name__ == '__main__':
    main()
