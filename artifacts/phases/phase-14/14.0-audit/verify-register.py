"""Check the Phase 14 audit register and its local evidence links."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import re
import sys

AUDIT = Path(__file__).resolve().parent
ROOT = AUDIT.parent
errors = []


def require(condition, message):
    if not condition:
        errors.append(message)


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))


def verify_local_path(base, entry, label):
    path, _, fragment = entry.partition('#')
    if not path or '://' in path or path.startswith('mailto:'):
        return
    target = base / path
    require(target.exists(), f'{label}: missing {entry}')
    if re.fullmatch(r'L\d+', fragment) and target.is_file():
        line_number = int(fragment[1:])
        with target.open(encoding='utf-8') as source:
            require(any(i == line_number for i, _ in enumerate(source, 1)), f'{label}: missing {entry}')


register = read_json(ROOT / 'requirements.json')
rows = register['requirements']
by_id = {row['id']: row for row in rows}
fields = {'id', 'description', 'origin', 'goal', 'dependencies', 'mandatory',
          'acceptance', 'status', 'evidence', 'commit', 'notes', 'blockers', 'history'}
require(len(by_id) == len(rows), 'Duplicate requirement ID')
require(Counter(row['status'] for row in rows) == register['counts'], 'Incorrect status totals')

inventory_md = (ROOT / 'REQUIREMENTS.md').read_text(encoding='utf-8')
documented_rows = re.findall(r'^\| `(BW14-[A-Z]+-\d+)` \| ([^|]+?) \| `([A-Z_]+)` \|', inventory_md, re.M)
require(documented_rows == [(row['id'], row['goal'], row['status']) for row in rows],
        'Markdown and JSON IDs, goals or statuses differ')
blocker_doc = (ROOT / 'BLOCKERS.md').read_text(encoding='utf-8')
for row in rows:
    ident = row['id']
    require(fields <= row.keys(), f'{ident}: required field absent')
    require(row['status'] in register['statusDefinitions'], f'{ident}: unknown status')
    require(all(dep in by_id and dep != ident for dep in row['dependencies']), f'{ident}: invalid dependency')
    require(all(f'| {block} |' in blocker_doc for block in row['blockers']), f'{ident}: missing blocker')
    require(row['status'] != 'VERIFIED' or bool(row['evidence']), f'{ident}: verification lacks evidence')
    for target in [row['origin']['document'], *row['evidence']]:
        verify_local_path(ROOT, target, ident)

visiting, visited = set(), set()


def visit(ident):
    if ident in visiting:
        errors.append(f'Circular requirement dependency at {ident}')
    if ident in visited or ident in visiting or ident not in by_id:
        return
    visiting.add(ident)
    for dep in by_id[ident]['dependencies']:
        visit(dep)
    visiting.remove(ident)
    visited.add(ident)


for ident in by_id:
    visit(ident)

trace = read_json(AUDIT / 'requirement-traceability.json')['criteria']
source = (AUDIT / 'request-original.txt').read_text(encoding='utf-8')
checklist_section = source.split('## 25.', 1)[1].split('## 26.', 1)[0]
checklist = [line.removeprefix('- [ ] ') for line in checklist_section.splitlines() if line.startswith('- [ ] ')]
audit_rows = [row for row in rows if row['goal'] == '14.0']
require(len(trace) == len(audit_rows) == len(checklist), '§25 and audit criteria differ in length')
for position, (criterion, row) in enumerate(zip(trace, audit_rows), 1):
    require(criterion['position'] == position and criterion['requirementId'] == row['id']
            and criterion['status'] == row['status']
            and criterion['promptCriterion'] == checklist[position - 1], f'Criterion {position}: trace differs from register')
    for target in criterion['evidence']:
        verify_local_path(AUDIT, target, row['id'])

provenance = read_json(AUDIT / 'baseline-provenance.json')
for name, expected in [('checks.log', provenance['checks']['logSha256']),
                       ('request-original.txt', provenance['source']['archivedCopySha256'])]:
    require(sha256((AUDIT / name).read_bytes()).hexdigest() == expected, f'{name}: unexpected digest')
require(register['referenceCommit'] == provenance['commit'], 'Baseline and register commits differ')

backlog = (ROOT / 'BACKLOG.md').read_text(encoding='utf-8')
historical = re.findall(r'^\| `(BW14-BKL-\d+)` \| [^|]+ \| `([A-Z0-9_]+)` \|', backlog, re.M)
require(historical == [(row['id'], row['historicalClassification']) for row in rows if row['goal'] == 'historical'],
        'Backlog IDs or classifications differ from register')

for page in ROOT.rglob('*.md'):
    for target in re.findall(r'\]\(([^\s()]+)\)', page.read_text(encoding='utf-8')):
        verify_local_path(page.parent, target, page.relative_to(ROOT))

for error in errors:
    print(error, file=sys.stderr)
if errors:
    sys.exit(1)
print(f'{len(rows)} IDs únicos, {len(trace)} critérios rastreados e {len(historical)} linhas históricas conferidas.')
print('Dependências, ligações locais, estados e hashes de fonte/log conferidos.')
