"""Build and verify the combined Phase 09 evidence bundle from the repo root."""
from hashlib import sha256
from pathlib import Path, PurePosixPath
from tempfile import NamedTemporaryFile
import sys
from zipfile import ZIP_DEFLATED, ZipFile

historic = Path('artifacts/phase-09-evidence.zip')
followup = Path('artifacts/followups/food09')
target = Path(sys.argv[1] if len(sys.argv) > 1 else 'artifacts/phase-09-com-food.zip')
expected = historic.with_suffix('.zip.sha256').read_text().split()[0]
assert sha256(historic.read_bytes()).hexdigest() == expected
selected = sorted(
    p for p in followup.rglob('*') if p.is_file() and not p.is_symlink()
    and p.suffix in {'.csv', '.gz', '.json', '.jsonl', '.log', '.md', '.mjs', '.patch', '.py', '.sha256', '.svg', '.ts', '.txt', '.zip'}
)
selected += [
    Path('CHANGELOG_FASE_09_COMPLETO.txt'),
    Path('tests/food-retry-regression.test.ts'),
    Path('packages/core/src/recovery/planning.ts'),
]

with NamedTemporaryFile(prefix='phase09-com-food-', suffix='.zip', dir=target.parent, delete=False) as temporary:
    staged = Path(temporary.name)
try:
    with ZipFile(historic) as original, ZipFile(staged, 'w', compression=ZIP_DEFLATED, compresslevel=6) as bundle:
        raw = set(original.namelist())
        assert len(raw) == len(original.namelist()) and original.testzip() is None
        initial = selected[-3]
        bundle.write(initial, str(initial))
        for name in original.namelist():
            relative = PurePosixPath(name)
            assert not relative.is_absolute() and '..' not in relative.parts
            bundle.writestr(name, original.read(name))
        extra_hashes = []
        for file in selected:
            assert file.stat().st_size < 50_000_000, file
            assert str(file) not in raw, file
            if file != initial:
                bundle.write(file, str(file))
            extra_hashes.append(f'{sha256(file.read_bytes()).hexdigest()}  {file}')
        bundle.writestr('artifacts/phase-09-com-food-members.sha256', '\n'.join(extra_hashes) + '\n')

    with ZipFile(staged) as actual, ZipFile(historic) as original:
        assert actual.testzip() is None
        assert len(actual.namelist()) == len(original.namelist()) + len(selected) + 1
        assert len(actual.namelist()) == len(set(actual.namelist()))
        for name in original.namelist():
            assert actual.read(name) == original.read(name), name
        for file in selected:
            assert actual.read(str(file)) == file.read_bytes(), file
        count = len(actual.namelist())
    staged.replace(target)
finally:
    staged.unlink(missing_ok=True)
digest = sha256(target.read_bytes()).hexdigest()
target.with_suffix('.zip.sha256').write_text(f'{digest}  {target.name}\n')
print(f'{target}: {count} verified members, {target.stat().st_size:,} bytes, sha256 {digest}')
