"""Create a new, isolated SpaceGlance fixture; refuses to reuse a directory."""
import os
import plistlib
import sys
from pathlib import Path

root = Path(sys.argv[1])
root.mkdir(parents=False, exist_ok=False)
project = root / 'Workspace' / 'ورودی build'
library = root / 'Library'
target = project / 'target'
def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)

write(project / 'Cargo.toml', b'[package]\nname="demo"\nversion="0.1.0"\n')
write(target / 'CACHEDIR.TAG', b'Signature: 8a477f597d28d172789f06886806bc55\n')
(target / 'debug/.fingerprint').mkdir(parents=True)
for i in range(512):
    write(target / 'debug/incremental' / ('demo-' + str(i % 8)) / 's-fixture' / (str(i) + '.o'), b'x' * 32768)
write(project / 'Personal/incremental/only-copy.txt', b'valuable')
write(project / 'Personal/Original film.mov', b'v' * 12582912)
write(project / 'deep/a/b/c/d/e/f/g/h/notes.txt', b'notes')
write(project / 'Photos.photoslibrary/Originals/photo', b'original')
os.link(project / 'Personal/Original film.mov', project / 'deep/second name')
(project / 'link').symlink_to('Personal', target_is_directory=True)
(project / 'denied').mkdir()
write(project / 'denied/private', b'private')
(project / 'denied').chmod(0)
with (project / 'sparse').open('wb') as sparse:
    sparse.truncate(100 * 1024**2)
for vendor in ['alpha', 'beta']:
    bundle = root / vendor / 'Studio.app' / 'Contents'
    identifier = 'org.' + vendor + '.studio'
    info = dict(CFBundlePackageType='APPL', CFBundleIdentifier=identifier,
                CFBundleName='Studio', CFBundleExecutable='Studio')
    write(bundle / 'Info.plist', plistlib.dumps(info, fmt=plistlib.FMT_BINARY))
    write(bundle / 'MacOS/Studio', b'#!/bin/sh\nexit 0\n')
    (bundle / 'MacOS/Studio').chmod(0o755)
    write(library / 'Caches' / identifier / 'tile', b'x' * 4096)
    write(library / 'Preferences' / (identifier + '.plist'), plistlib.dumps({'theme':'blue'}))
    write(library / 'Application Support' / identifier / 'only-copy', b'personal')
write(library / 'Group Containers/group.org.studio/Shared project', b'shared')
for name in ['Checked file', 'Changed file']:
    write(root / 'Batch' / name, b'x' * 4096)

if "--stress" in sys.argv[2:]:
    first = root / 'Stress' / '0000'
    write(first, b'z' * (10 * 1024**2))
    for i in range(1, 501):
        os.link(first, first.parent / f'{i:04d}')
print(root)
