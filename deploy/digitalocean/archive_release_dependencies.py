#!/usr/bin/env python3
"""Archive at most one cold production dependency tree. Default to a dry run."""
import argparse
import collections
import contextlib
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import tempfile
import time

from cleanup_build_cache import (FLAGS, KEEP_NEWEST, LOCK, ROOT, emit, identity,
                                 mount_paths, release_links)

VAULT = Path('/var/backups/roove-bi-dependencies')
PROC = Path('/proc')
CONFIG = [Path(p) for p in ('/etc/systemd/system', '/etc/cron.d', '/var/spool/cron',
                            '/usr/local/bin', '/etc/nginx', '/etc/crontab')]
NAME = re.compile(r'(?:[a-f0-9]{12}-production|[a-f0-9]{8}-\d{8}-\d{6})')
AGE = 30 * 86400
GIB = 1024 ** 3
RESERVE = 4 * GIB
MAX_TAR = 2 * GIB
PENDING = '.roove-archive-pending'
TAR = ['tar', '--format=posix', '--numeric-owner', '--sort=name',
       '--pax-option=exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime',
       '-cf', '-', 'node_modules']


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def canonical(path):
    return path.is_dir() and path.resolve(strict=True) == path


def digest(path):
    with path.open('rb') as source:
        return hashlib.file_digest(source, 'sha256').hexdigest()


def process_paths():
    """Inspect actual references, including processes whose cwd is elsewhere."""
    for proc in PROC.iterdir():
        if not proc.name.isdigit() or proc.name == str(os.getpid()):
            continue
        try:
            for entry in [proc / 'cwd', proc / 'exe', proc / 'root', *(proc / 'fd').iterdir()]:
                try:
                    yield os.fsencode(os.readlink(entry))
                except (FileNotFoundError, ProcessLookupError):
                    continue
            yield (proc / 'cmdline').read_bytes()
            with (proc / 'maps').open('rb') as maps:
                yield from maps
        except (FileNotFoundError, ProcessLookupError):
            continue  # Exited task. Other errors, including permission failures, abort.


def pinned(root):
    refs = re.compile(re.escape(os.fsencode(root)) + rb'/([a-f0-9-]+(?:production)?)')
    used = {root / os.fsdecode(m[1]) for line in process_paths() for m in refs.finditer(line)}
    paths = [str(p) for p in CONFIG if p.exists()]
    if paths:
        scan = subprocess.run(['grep', '-rIohE', str(root) + '/[a-f0-9-]+(production)?', *paths],
                              capture_output=True, timeout=20)
        require(scan.returncode in (0, 1), 'Cannot inspect service references')
        used.update(Path(os.fsdecode(line)) for line in scan.stdout.splitlines())
    return used


def aliases(root):
    links = release_links(root)
    # An alias may pin a release subdirectory rather than the release itself.
    for link in root.iterdir():
        if link.is_symlink():
            target = link.resolve(strict=True)
            if target.is_relative_to(root) and target != root:
                links[link.name] = root / target.relative_to(root).parts[0]
    return links


def newest(root):
    def built(d):
        marker = d / '.next/BUILD_ID'
        if marker.is_file() and marker.resolve() == marker:
            return marker.stat().st_mtime
        return d.stat().st_mtime
    releases = [p for p in root.iterdir() if canonical(p) and NAME.fullmatch(p.name)]
    return set(sorted(releases, key=lambda p: (built(p), p.name), reverse=True)[:KEEP_NEWEST])


def mounted(release):
    return any(p.is_relative_to(release) for p in mount_paths(PROC / 'self/mountinfo'))


def markers(d):
    paths = [d / 'package.json', d / 'package-lock.json', d / '.next/BUILD_ID']
    for path in paths:
        if not path.is_file() or path.resolve() != path or not 0 < path.stat().st_size <= 8 * 1024**2:
            return None
    if json.loads(paths[0].read_bytes()).get('name') != 'roove-bi':
        return None
    if json.loads(paths[1].read_bytes()).get('name') != 'roove-bi':
        return None
    build = paths[2].read_text().strip()
    if not re.fullmatch('[a-zA-Z0-9_-]{1,200}', build):
        return None
    return {'build_id': build, 'lock_sha256': digest(paths[1]), 'package_sha256': digest(paths[0])}


def cold(path, cutoff):
    s = path.lstat()
    return max(s.st_ctime, s.st_mtime) < cutoff


def inventory(tree, cutoff, owner):
    """Only regular package files, contained relative symlinks and internal hard links."""
    device = tree.stat().st_dev
    missing = collections.Counter()
    size = count = 0
    stack = [tree]
    while stack:
        path = stack.pop()
        s = path.lstat()
        if (s.st_dev != device or s.st_uid != owner or max(s.st_mtime, s.st_ctime) >= cutoff
                or s.st_mode & 0o6000 or os.listxattr(path, follow_symlinks=False)):
            return None
        count += 1
        if stat.S_ISDIR(s.st_mode):
            stack.extend(path.iterdir())
        elif stat.S_ISLNK(s.st_mode):
            if (s.st_nlink != 1 or os.path.isabs(os.readlink(path))
                    or not path.resolve(strict=True).is_relative_to(tree)):
                return None
        elif stat.S_ISREG(s.st_mode):
            if s.st_nlink > 1:
                if s.st_ino in missing:
                    missing[s.st_ino] -= 1
                    continue
                missing[s.st_ino] = s.st_nlink - 1
            size += s.st_size
        else:
            return None
        if size > MAX_TAR or count > 100000:
            return None
    if any(missing.values()) or not size:
        return None
    return {'files_and_dirs': count, 'logical_bytes': size}


def app_pid(current):
    pid = subprocess.check_output(['systemctl', 'show', 'roove-bi.service', '-p', 'MainPID',
                                   '--value'], text=True, timeout=10).strip()
    require(pid.isdigit() and int(pid) > 1 and (PROC / pid / 'cwd').resolve(strict=True) == current,
            'Application is not running from current')
    return pid


def busy(vault):
    mem = (PROC / 'meminfo').read_text()
    available = int(re.search(r'^MemAvailable:\s+(\d+) kB', mem, re.M)[1]) * 1024
    return (available < GIB or os.getloadavg()[0] >= (os.cpu_count() or 1) * 0.75
            or shutil.disk_usage(vault).free < RESERVE + MAX_TAR + 64 * 1024**2)


@contextlib.contextmanager
def directory(path, parent=None):
    fd = os.open(path, FLAGS, dir_fd=parent)
    try:
        yield fd
    finally:
        os.close(fd)


def tar_hash(fd, target=None):
    """Hash the full canonical tar, including hard links, permissions and mtimes."""
    h = hashlib.sha256()
    size = 0
    with subprocess.Popen(TAR, stdout=subprocess.PIPE, cwd=f'/proc/self/fd/{fd}',
                          pass_fds=(fd,)) as tar:
        while chunk := tar.stdout.read(1024 * 1024):
            size += len(chunk)
            require(size <= MAX_TAR, 'Archive exceeded size budget')
            h.update(chunk)
            if target:
                target.write(chunk)
        require(tar.wait() == 0, 'tar failed')
    return h.hexdigest()


def verify(archive, meta):
    require(digest(archive) == meta['sha256'], 'Compressed archive changed')
    with subprocess.Popen(['zstd', '-qdc', str(archive)], stdout=subprocess.PIPE) as zstd:
        actual = hashlib.file_digest(zstd.stdout, 'sha256').hexdigest()
        require(zstd.wait() == 0 and actual == meta['tar_sha256'], 'Invalid archive contents')


def publish(fd, destination, meta):
    """Commit both files durably before detaching anything from the release."""
    vault = destination.parent
    with tempfile.TemporaryDirectory(dir=vault, prefix='.writing-') as tmp:
        work = Path(tmp)
        archive = work / 'node_modules.tar.zst'
        with archive.open('xb') as stream:
            with subprocess.Popen(['zstd', '-q', '--single-thread', '-3', '-c'],
                                  stdin=subprocess.PIPE, stdout=stream) as zstd:
                meta['tar_sha256'] = tar_hash(fd, zstd.stdin)
                zstd.stdin.close()
                require(zstd.wait() == 0, 'Compression failed')
            os.fsync(stream.fileno())
        meta.update(sha256=digest(archive), archive_bytes=archive.stat().st_size)
        verify(archive, meta)
        with (work / 'manifest.json').open('x') as f:
            json.dump(meta, f, sort_keys=True, indent=2)
            f.flush()
            os.fsync(f.fileno())
        with directory(work) as work_fd, directory(vault) as vault_fd:
            os.fsync(work_fd)
            rename_new(vault_fd, work.name, vault_fd, destination.name)
            os.fsync(vault_fd)
    require(json.loads((destination / 'manifest.json').read_bytes()) == meta, 'Manifest mismatch')


def rename_new(src_fd, src, dst_fd, dst):
    # Linux RENAME_NOREPLACE. Never overwrite a restored tree or prior archive.
    rename = ctypes.CDLL(None, use_errno=True).renameat2
    if rename(src_fd, os.fsencode(src), dst_fd, os.fsencode(dst), 1):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))


def detach(fd, original, destination, meta, guard):
    require(shutil.rmtree.avoids_symlink_attacks, 'fd-relative removal required')
    os.mkdir(PENDING, 0o700, dir_fd=fd)
    with directory(PENDING, fd) as hold:
        require(os.fstat(hold).st_uid == os.geteuid() and not os.listdir(hold), 'Invalid holding directory')
        rename_new(fd, 'node_modules', hold, 'node_modules')
        try:
            s = os.stat('node_modules', dir_fd=hold, follow_symlinks=False)
            require((s.st_dev, s.st_ino) == original and stat.S_ISDIR(s.st_mode), 'Tree changed')
            require(tar_hash(hold) == meta['tar_sha256'], 'Source changed after compression')
            require(digest(destination / 'node_modules.tar.zst') == meta['sha256'], 'Archive changed')
            require(json.loads((destination / 'manifest.json').read_bytes()) == meta, 'Manifest changed')
            guard()
        except BaseException:
            rename_new(hold, 'node_modules', fd, 'node_modules')
            os.rmdir(PENDING, dir_fd=fd)
            raise
        # A failure from here leaves a verified archive and a visible pending marker.
        shutil.rmtree('node_modules', dir_fd=hold)
        os.rmdir(PENDING, dir_fd=fd)
        os.fsync(fd)


def run(apply=False):
    require(canonical(ROOT) and canonical(VAULT), 'Missing or redirected production paths')
    require(VAULT.stat().st_uid == os.geteuid() and stat.S_IMODE(VAULT.stat().st_mode) == 0o700,
            'Expected private archive directory')
    require(VAULT.stat().st_dev == ROOT.stat().st_dev, 'Unexpected archive filesystem')
    fd = os.open(LOCK, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'r+') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return {'status': 'skipped', 'reason': 'maintenance-lock-busy'}
        require(not any(p.name.startswith('.writing-') for p in VAULT.iterdir()),
                'Interrupted archive in vault, inspect manually')
        require(not any(os.path.lexists(d / PENDING) for d in ROOT.iterdir() if canonical(d)),
                'Interrupted removal, inspect manually')
        if busy(VAULT):
            return {'status': 'skipped', 'reason': 'resource-pressure'}
        return select_one(apply, time.time() - AGE, pwd.getpwnam('roove').pw_uid)


def select_one(apply, cutoff, owner):
    links = aliases(ROOT)
    pid = app_pid(links['current'])
    protected = set(links.values()) | newest(ROOT) | pinned(ROOT)
    roots = (identity(ROOT), identity(VAULT))
    candidates = []
    for d in ROOT.iterdir():
        if not NAME.fullmatch(d.name) or not canonical(d) or d in protected:
            continue
        tree = d / 'node_modules'
        if (not canonical(tree) or not (tree / '.package-lock.json').is_file()
                or (tree / '.package-lock.json').is_symlink() or mounted(d) or os.path.lexists(VAULT / d.name)
                or os.path.lexists(d / '.keep-node-modules')):
            continue
        if not all(cold(p, cutoff) for p in (d, tree)):
            continue
        meta = markers(d)
        if meta and all(cold(p, cutoff) for p in (d / '.next/BUILD_ID', d / 'package.json',
                                                  d / 'package-lock.json')):
            candidates.append(((d / '.next/BUILD_ID').stat().st_mtime, d, meta))

    for _, d, meta in sorted(candidates):
        tree = d / 'node_modules'
        dest = VAULT / d.name
        original = identity(tree)
        parent = identity(d)
        info = inventory(tree, cutoff, owner)
        if info is None:
            emit('ineligible', release=d.name, reason='unsafe-or-recent-dependencies')
            continue

        def guard():
            require((identity(ROOT), identity(VAULT)) == roots and identity(d) == parent
                    and canonical(d) and aliases(ROOT) == links and d not in newest(ROOT)
                    and app_pid(links['current']) == pid and not mounted(d)
                    and not os.path.lexists(d / '.keep-node-modules') and markers(d) == meta
                    and d not in pinned(ROOT), 'Release safety check changed')

        guard()
        result = {'release': d.name, **info}
        if not apply:
            return {'status': 'would-archive', **result}
        if busy(VAULT):
            return {'status': 'skipped', 'reason': 'resource-pressure'}
        manifest = {**result, **meta, 'created_at': int(time.time())}
        with directory(ROOT) as root_fd, directory(d.name, root_fd) as fd:
            s = os.fstat(fd)
            require((s.st_dev, s.st_ino) == parent and identity(tree) == original, 'Source changed')
            publish(fd, dest, manifest)
            guard()
            require(identity(tree) == original and cold(d, cutoff) and inventory(tree, cutoff, owner) == info,
                    'Dependency inventory changed')
            require(shutil.disk_usage(VAULT).free >= RESERVE, 'Free space below reserve')
            guard()
            detach(fd, original, dest, manifest, guard)
        return {'status': 'archived', 'free_bytes': shutil.disk_usage(VAULT).free, **manifest}
    return {'status': 'nothing-eligible'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    os.umask(0o077)
    try:
        require(os.geteuid() == 0, 'Run as root for a complete process inventory')
        emit('summary', apply=args.apply, **run(args.apply))
    except Exception as exc:
        emit('error', message=str(exc))
        raise SystemExit(1)
