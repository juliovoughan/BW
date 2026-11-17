"""Archive the final Phase 09 raw observations. Uses only Python's standard library."""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

RUNS = ("main-1000-final-1d", "main-3000-final-30d", "main-10000-final-1d")
CHECKSUM = lambda data: hashlib.sha256(data).hexdigest()


def inputs(root):
    retained = set()
    runs = []
    for name in RUNS:
        directory = root / name
        manifest = json.loads((directory / "progress.json").read_bytes())
        if manifest["status"] != "PASSED" or manifest["boundary"]["time"] != manifest["targetTime"]:
            raise ValueError(f"Incomplete source: {directory}")
        retained.update([directory / "progress.json", directory / "audit09-config.json"])
        for group in ["attempts", "controllers"]:
            retained.update(f for f in (directory / group).rglob("*") if f.is_file())
        retained.update(f for f in (directory / "audit09").glob("*/*") if f.is_file())
        runs.append({**{k: manifest[k] for k in ("runId", "source", "config", "completedDays", "status", "boundary")},
                     "sourceDirectory": str(directory), "checkpointDirectory": str(directory / "checkpoints")})
    retained.update(root.glob("final-3000-30d-completion*.log"))
    retained.add(root / "final-3000-30d-completion.json")
    return sorted(retained), runs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    root, output = args.source.resolve(), args.output.resolve()
    members, runs = inputs(root)
    output.mkdir(parents=True, exist_ok=True)
    archive = output / "endurance-final.zip"
    index_file = output / "index.json"
    if archive.exists() or index_file.exists():
        raise FileExistsError("Choose a fresh output directory.")
    records = {}
    with ZipFile(archive, "x", compression=ZIP_DEFLATED) as compressed:
        for path in members:
            if path.is_symlink() or path.resolve() != path:
                raise ValueError(f"Unexpected symlink: {path}")
            relative = path.relative_to(root).as_posix()
            data = path.read_bytes()
            item = ZipInfo(relative, date_time=(1980, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            compressed.writestr(item, data, compress_type=ZIP_DEFLATED, compresslevel=9)
            records[relative] = {"bytes": len(data), "sha256": CHECKSUM(data)}
    with ZipFile(archive) as result:
        if result.namelist() != list(records):
            raise ValueError("Archive membership mismatch")
        for member, recorded in records.items():
            data = result.read(member)
            if recorded != {"bytes": len(data), "sha256": CHECKSUM(data)} or data != (root / member).read_bytes():
                raise ValueError(f"Archive or source changed: {member}")
    info = {"format": "phase09-raw-final-v1", "source": str(root), "runs": runs, "archive": archive.name,
            "bytes": archive.stat().st_size, "sha256": CHECKSUM(archive.read_bytes()),
            "totalFiles": len(records), "totalOriginalBytes": sum(row["bytes"] for row in records.values()),
            "verification": "Every decompressed member matched the original source bytes after writing.",
            "members": records}
    index_file.write_text(json.dumps(info, indent=2, ensure_ascii=False) + "\n")
    print(info["totalFiles"], info["totalOriginalBytes"], info["bytes"], info["sha256"])


if __name__ == "__main__":
    main()
