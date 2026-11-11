"""Standalone audit figures from compact CSVs; never loads a simulated world."""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import hashlib
import json
import platform
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np


def read_csv(path: Path) -> list[dict[str, str]]:
    with path.open(encoding="utf-8", newline="") as stream:
        return list(csv.DictReader(stream))


def values(rows: list[dict[str, str]], key: str) -> np.ndarray:
    def number(value: str | None) -> float:
        try:
            return float(value) if value not in (None, "", "null") else np.nan
        except ValueError:
            return np.nan

    return np.array([number(row.get(key)) for row in rows])


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--reports", required=True)
    args = parser.parse_args()
    root = Path(args.reports).resolve()
    if (root / "manifest.json").exists():
        raise RuntimeError("Phase evidence is immutable; use a fresh report directory")
    daily_path, hourly_path = root / "daily-metrics.csv", root / "hourly-needs.csv"
    summary_path = root / "audit-summary.json"
    summary = json.loads(summary_path.read_text(encoding="utf-8"))
    daily = [row for row in read_csv(daily_path) if row.get("status", '"CONFIRMED"').strip('"') == "CONFIRMED"]
    hourly = read_csv(hourly_path)
    if not daily:
        raise RuntimeError("No confirmed daily points to plot")
    output = root / "plots"
    output.mkdir(exist_ok=True)
    plt.rcParams.update({"font.family": "DejaVu Sans", "font.size": 10, "axes.grid": True, "grid.alpha": .2,
                         "axes.spines.top": False, "axes.spines.right": False, "svg.fonttype": "none"})
    generated: list[Path] = []

    def save(figure: plt.Figure, name: str) -> None:
        figure.tight_layout()
        for extension in ("png", "svg"):
            path = output / f"{name}.{extension}"
            figure.savefig(path, dpi=180)
            generated.append(path)
        plt.close(figure)

    def observed_line(axis: plt.Axes, x: np.ndarray, y: np.ndarray, *, step: float = 1, **kwargs: object) -> None:
        """Break the line at missing observations instead of filling an unobserved gap."""
        breaks = np.flatnonzero(~np.isclose(np.diff(x), step)) + 1
        line_x, line_y = np.insert(x, breaks, np.nan), np.insert(y, breaks, np.nan)
        axis.plot(line_x, line_y, **kwargs)

    day = values(daily, "day")
    completed = int(summary["completedDays"])
    status = str(summary["status"])
    audit_label = f"{status} · {completed} dias concluídos"
    boundary_label = f"{len(daily)} fronteiras confirmadas (dias {day.min():g}–{day.max():g}), às 07:00"
    residents = values(daily, "residents")
    critical = values(daily, "hungerAtLeast90")
    fig, axes = plt.subplots(3, 1, figsize=(11, 9), sharex=True)
    fig.suptitle(f"Blackwater — população e alimentação\n{audit_label} · {boundary_label}", fontsize=13)
    observed_line(axes[0], day, residents, marker="o", markersize=3, label="Residentes")
    observed_line(axes[0], day, values(daily, "jobs"), label="Empregados")
    axes[0].set_ylabel("Cidadãos")
    axes[0].legend()
    observed_line(axes[1], day, values(daily, "hungerMean"), label="Fome média (0–100)")
    observed_line(axes[1], day, np.divide(critical * 100, residents, out=np.full_like(critical, np.nan), where=residents > 0), label="Residentes com fome ≥90 (%)")
    axes[1].set_ylim(0, 103)
    axes[1].set_ylabel("Fome (0–100) / %")
    axes[1].legend()
    adjacent_days = np.isclose(np.diff(day), 1)
    for key, label in [("producedFoodCumulative", "Unidades produzidas / 24 h"), ("consumedFoodCumulative", "Unidades consumidas / 24 h")]:
        flow = np.where(adjacent_days, np.diff(values(daily, key)), np.nan)
        observed_line(axes[2], day[1:], flow, label=label)
    axes[2].set_ylabel("Unidades de alimento / 24 h")
    axes[2].set_xlabel("Dia lógico confirmado (07:00); unidades de alimento não medem nutrição")
    axes[2].legend()
    save(fig, "population-food")

    fig, axes = plt.subplots(3, 1, figsize=(11, 9), sharex=True)
    fig.suptitle(f"Blackwater — avanço, memória e save portátil\n{audit_label} · {boundary_label}", fontsize=13)
    observed_line(axes[0], day, values(daily, "engineCpuMs") / 1000, label="CPU de avanço (user + system)")
    observed_line(axes[0], day, values(daily, "engineWallMs") / 1000, label="Tempo de parede de avanço")
    axes[0].set_ylabel("Segundos / dia simulado")
    axes[0].legend()
    observed_line(axes[1], day, values(daily, "sampledPeakRssBytes") / 1024**2, marker="o", markersize=3)
    axes[1].set_ylabel("Pico RSS amostrado (MiB)")
    observed_line(axes[2], day, values(daily, "saveBytes") / 1024**2, marker="o", markersize=3)
    axes[2].set_ylabel("Save portátil (MiB)")
    axes[2].set_xlabel("Dia lógico confirmado; RSS amostrado pode omitir picos síncronos")
    save(fig, "performance-memory")

    if hourly and "meanHunger" in hourly[0]:
        rows = [row for row in hourly if float(row.get("elapsedDays", "0")) > 0]
        hours = values(rows, "hourOfDay")
        fig, axes = plt.subplots(3, 1, figsize=(11, 10))
        counts = [int(np.sum(hours == hour)) for hour in range(24)]
        fig.suptitle(f"Blackwater — necessidades e atividades horárias\n{audit_label} · {len(rows):,} endpoints após o estado inicial".replace(",", " "), fontsize=13)
        def hourly_means(key: str) -> np.ndarray:
            data = values(rows, key)
            return np.array([np.nanmean(data[hours == hour]) if np.any(hours == hour) else np.nan for hour in range(24)])
        axes[0].plot(range(24), hourly_means("meanHunger"), "o-", label="Fome média")
        axes[0].plot(range(24), hourly_means("hungerP95"), label="Média dos p95 de fome por endpoint")
        count_label = str(counts[0]) if len(set(counts)) == 1 else f"{min(counts)}–{max(counts)}"
        axes[0].set_title(f"Perfil do relógio nos {completed} dias · {count_label} amostras por hora", fontsize=11)
        axes[0].set_ylim(0, 103)
        axes[0].set_ylabel("Escala 0–100")
        axes[0].legend()
        axes[0].set_xticks(range(24))
        axes[0].set_xlim(0, 23)
        for key, label in [("sleeping", "Dormindo"), ("working", "Trabalhando"), ("eating", "Em ação de comer")]:
            axes[1].plot(range(24), hourly_means(key), label=label)
        axes[1].set_ylabel("Cidadãos médios / endpoint")
        axes[1].set_xlabel("Hora local lógica; ação de comer não comprova consumo concluído")
        axes[1].set_xticks(range(24))
        axes[1].set_xlim(0, 23)
        axes[1].legend()
        elapsed_hours = values(rows, "elapsedDays") * 24
        last_hour = elapsed_hours.max()
        recent = elapsed_hours >= last_hour - 100 - 1e-7
        recent_hours = elapsed_hours[recent] - last_hour
        for key, label in [("meanHunger", "Fome média"), ("hungerP95", "p95 de fome por endpoint")]:
            observed_line(axes[2], recent_hours, values(rows, key)[recent], label=label)
        axes[2].set_title(f"Últimas 100 horas · {int(recent.sum())} endpoints observados", fontsize=11)
        axes[2].set_ylim(0, 103)
        axes[2].set_ylabel("Fome (0–100)")
        axes[2].set_xlabel(f"Horas em relação ao último endpoint (dia {last_hour / 24:g}, 07:00)")
        axes[2].legend()
        save(fig, "hourly-needs-activities")

    provenance = {"recordedAt": dt.datetime.now(dt.timezone.utc).isoformat(), "python": platform.python_version(), "matplotlib": matplotlib.__version__,
                  "auditStatus": status, "completedDays": completed,
                  "confirmedDailyPoints": len(daily), "hourlyPoints": len(hourly),
                  "plotter": {"path": str(Path(__file__).resolve().relative_to(Path(__file__).resolve().parents[2])), "sha256": digest(Path(__file__))},
                  "inputs": [{"path": path.name, "sha256": digest(path)} for path in (daily_path, hourly_path, summary_path)],
                  "outputs": [{"path": str(path.relative_to(root)), "bytes": path.stat().st_size, "sha256": digest(path)} for path in generated],
                  "limitations": ["Only committed daily/hourly points supplied by the report collector are plotted.", "Lines guide the eye; they are not an unobserved continuous simulation trace.", "Daily food flow differences are shown only for adjacent confirmed days. Missing time observations break trace lines.", "RSS is sampled. CPU and wall are different. No future days are filled with zeros."]}
    (output / "provenance.json").write_text(json.dumps(provenance, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"status": "GENERATED", "figures": len(generated), "directory": str(output)}))


if __name__ == "__main__":
    main()
