"""Build a closed admin-only ZIP from the isolated SA member build and database sources."""
import hashlib
import json
import sys
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

sa = Path(__file__).resolve().parents[1]
base = sa.parents[1] / 'output/me-sa-validation-0342/runtime'
inventory = json.loads((base / 'inventory.json').read_bytes())
entries = inventory['entries']
digest = hashlib.sha256(json.dumps(entries, separators=(',', ':')).encode()).hexdigest()
if digest != 'c38325b343cd2497dc94d73f1c89bd13203971c821ae31709a050a792114f853':
    raise SystemExit('Unexpected member dependencies')
files = {}
for path, expected in entries:
    if not path.startswith('node_modules/') or path.split('/')[1] in {'svix', 'standardwebhooks'}:
        continue
    src = base / 'member' / path
    if src.resolve() != src or hashlib.sha256(data := src.read_bytes()).hexdigest() != expected:
        raise SystemExit('Dependency drift')
    files['qa/' + path] = data

for name in ['src/member-schema.mjs', 'src/member-schema.sql', 'src/luna-runtime.sql',
             'db/resend-feedback.sql', 'db/registered-identity.sql',
             'release/member-database.mjs', 'release/member-pg-init.sh', 'release/member-pg-host.py',
             *(f'db/{i:03}.sql' for i in range(1, 15))]:
    src = sa / name
    if src.resolve() != src:
        raise SystemExit('Source link')
    target = 'member-pg-host.py' if name.endswith('.py') else 'qa/' + name
    files[target] = src.read_bytes().replace(b'\r\n', b'\n')
files['passwd'] = b'root:x:0:0:root:/root:/bin/sh\npostgres:x:25431:25431:PostgreSQL:/var/lib/postgresql:/bin/sh\n'
files['group'] = b'root:x:0:\npostgres:x:25431:\n'
out = Path(sys.argv[1])
with ZipFile(out, 'x') as archive:
    for path, data in sorted(files.items()):
        archive.writestr(ZipInfo(path), data, compress_type=ZIP_DEFLATED)
print('DB_ADMIN', len(files), out.stat().st_size, hashlib.sha256(out.read_bytes()).hexdigest())
