"""Build and audit a clean source-only release with the standard library."""
import re
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
VERSION = sys.argv[1] if len(sys.argv) > 1 else '1.4'
if not re.fullmatch(r'\d+\.\d+(?:\.\d+)?', VERSION):
    raise SystemExit('Invalid version')
OUT = ROOT / f'tradepulse-x-v{VERSION}.zip'
TEMP = OUT.with_suffix('.zip.tmp')
EXCLUDED_DIRS = {'.git','node_modules','.venv','venv','__pycache__','.pytest_cache','dist','build','coverage','playwright-report','test-results','tmp','temp','logs','.vite','.idea','.vscode','.mypy_cache','.ruff_cache'}
EXCLUDED_SUFFIXES = ('.zip','.zip.tmp','.log','.dump','.sql.gz','.pyc','.pyo','.pem','.key','.p12','.pfx','.sqlite','.sqlite3','.db','.tsbuildinfo')

def prohibited(name):
    parts = PurePosixPath(name).parts
    return (any(part in EXCLUDED_DIRS for part in parts) or
            any(part.startswith('.env') and part != '.env.example' for part in parts) or
            any(part.lower().endswith(EXCLUDED_SUFFIXES) for part in parts) or
            any(part in {'.DS_Store','Thumbs.db','id_rsa','id_ed25519'} for part in parts))

import os
try:
    with ZipFile(TEMP, 'w', ZIP_DEFLATED, compresslevel=9) as z:
        for directory, dirs, files in os.walk(ROOT, followlinks=False):
            base = Path(directory)
            dirs[:] = sorted(d for d in dirs if not prohibited((base / d).relative_to(ROOT).as_posix()) and not (base / d).is_symlink())
            for name in sorted(files):
                f = base / name
                rel = f.relative_to(ROOT).as_posix()
                if not prohibited(rel) and not f.is_symlink():
                    z.write(f, rel)
    with ZipFile(TEMP) as z:
        entries = z.namelist()
        if any(prohibited(n) for n in entries) or len(entries) != len(set(entries)):
            raise RuntimeError('Prohibited or duplicate archive entries')
        if not {'.env.example','package-lock.json','package.json','README.md'}.issubset(entries):
            raise RuntimeError('Required release files are missing')
        bad = z.testzip()
        if bad is not None:
            raise RuntimeError(f'ZIP integrity failed: {bad}')
    TEMP.replace(OUT)
    print(f'Clean source archive verified: {OUT} ({OUT.stat().st_size:,} bytes, {len(entries)} files)')
finally:
    TEMP.unlink(missing_ok=True)
