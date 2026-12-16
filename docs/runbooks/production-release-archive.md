# Production release dependency archives

This is a separate maintenance release. It requires a reviewed main commit,
passing CI and explicit production authorization. No database change, application
build, service restart or staging access is needed on the host.

## Retention and load

- The oneshot checks at 01:35, 03:35 and 05:35 Asia/Jakarta with up to two minutes
  of jitter and 30 seconds of timer accuracy. Missed checks do not run on boot.
  Each invocation archives at most one eligible release, oldest build first.
- Only a direct production release named like `0123456789ab-production` or
  `01234567-20261215-013500` is considered. Only its top-level `node_modules`
  can be removed. The release, build marker, manifests and dependencies must be
  unchanged for **more than 21 days** by mtime and ctime. Exactly 21 days
  is still protected. This threshold does not expire existing archives.
- Current, previous, other release aliases, the three newest recognized releases,
  mounted paths, process references and literal paths in checked service, cron and
  nginx configs are excluded. Pin anything used indirectly or by an external
  integration with a `.keep-node-modules` file in that release under the shared
  lock. Dynamic or relative references cannot always be detected.
- Production builds, rollback, cache cleaning and this job use the same exclusive
  lock. An occupied lock skips the job. A deploy started during archiving may wait
  for this one release. Disable the timer and wait for an active job to finish
  before urgent scheduled work. Never bypass the lock.
- Skip below 1 GiB available memory, at one-minute load >= 75% of CPU count, or
  below 6 GiB + 64 MiB free space. Allow a maximum 2 GiB tar stream and check
  the 4 GiB reserve again before removal. The service uses idle I/O, nice 19,
  a 50% single-core CPU quota, a 384 MiB memory limit and an eight-minute timeout.
- No expiry or automatic pruning of archives. Monitor free space, age backlog,
  skipped jobs and failures. More than three releases per day over time or a
  growth in archives can still fill the host. Plan capacity before free space
  reaches the skip threshold. Same-disk archives do not cover disk loss.

## Installation and activation

From the exact reviewed checkout on the host, as root, first confirm Python
3.11+, GNU tar, GNU grep, zstd, Linux renameat2, the roove account and systemd.
Check that the installed `cleanup_build_cache.py` matches the same checkout.
The archive job imports its lock and filesystem helpers. Resolve any mismatch
separately before proceeding. Record the commit, checksums, PID, build ID,
current and previous links, timer status and available disk before activation.

For updates stop the archive timer first, wait for its service to finish and
retain the old files. In a shell holding the maintenance lock, install only
the new archive script and units from the reviewed checkout. Do not redirect
an existing vault, follow a symlink or replace a pre-existing directory.

```bash
# Run from deploy/digitalocean
set -euo pipefail
lib=/usr/local/lib/roove-bi-maintenance
vault=/var/backups/roove-bi-dependencies
(
  flock -x 9
  cmp cleanup_build_cache.py "$lib/cleanup_build_cache.py"
  test "$(realpath -e "$lib")" = "$lib"
  test ! -L "$vault"
  if ! test -e "$vault"; then mkdir -m 700 "$vault"; fi
  test "$(stat -c %u:%a "$vault")" = 0:700
  install -m 644 archive_release_dependencies.py "$lib/"
  install -m 644 roove-bi-release-archive.{service,timer} /etc/systemd/system/
  systemd-analyze verify /etc/systemd/system/roove-bi-release-archive.{service,timer}
  systemctl daemon-reload
) 9>/run/lock/roove-bi-release-maintenance.lock
sha256sum "$lib"/{archive_release_dependencies,cleanup_build_cache}.py /etc/systemd/system/roove-bi-release-archive.{service,timer}
python3 -E -s -B "$lib/archive_release_dependencies.py"
```

The last command is a dry run. It takes the lock itself. Review the single
`would-archive` candidate or `nothing-eligible`. For a skipped run retry when
idle. Resolve errors first. Check PID, links, expected HTTP responses and sync
and stock timers again. Only then enable the timer for the next overnight window.

```bash
systemctl enable --now roove-bi-release-archive.timer
systemctl list-timers --all roove-bi-release-archive.timer
journalctl -u roove-bi-release-archive.service --no-pager -n 30
```

Check the first scheduled result and verify the same health signals and disk
usage. Disable with `systemctl disable --now roove-bi-release-archive.timer`.
Let the oneshot finish. Retain the vault and restore previous maintenance files
under the lock if needed. Leave the app and other timers alone.

## Verification and interrupted runs

Each release gets a root-private directory in the vault containing
`node_modules.tar.zst` and `manifest.json`. Only regular files, internal hard
links and contained relative symlinks owned by roove are accepted. The job
checks the compressed SHA-256 and the decompressed deterministic tar SHA-256,
fsyncs the archive and manifest and publishes atomically without overwriting.
It then moves the source to a private directory inside the release, compares
its full tar stream again and rechecks release guards before fd-relative removal.

If the last comparison or guard fails, the job attempts to move the original
back without overwriting anything. Any existing archive prevents re-archiving
that release, including after manual recovery. A hard stop can leave
`.writing-*` in the vault or `.roove-archive-pending` in a release. These block
the next run. Disable the timer, wait for the service to exit and inspect under
the shared lock. Preserve all evidence. A partially removed tree must never be
activated. Recover from the verified published archive when necessary. Move
leftovers to separate protected storage only after manual reconciliation.

## Restore before rolling back

The manual batch from 15 December 2026 has its own RESTORE.txt and flat
archive layout. Use that guide for those versions. For an automated archive,
disable the timer, wait for the service and hold the release lock for the whole
restore. Check there is sufficient space and the release is inactive, with no
mounts, live references, pending work or existing dependency tree. As root,
set RELEASE to the exact directory name, then run the following in the locked
shell. Keep the original archive.

```bash
(
  set -euo pipefail
  umask 077
  cd /usr/local/lib/roove-bi-maintenance
  python3 -E -s -B - "$RELEASE" <<'PY'
import json, os, subprocess, sys, tempfile
import archive_release_dependencies as job
name = sys.argv[1]
job.require(job.NAME.fullmatch(name), 'Unrecognized release')
release, vault = job.ROOT / name, job.VAULT / name
job.require(job.canonical(release) and job.canonical(vault), 'Unexpected path')
job.require(release not in job.aliases(job.ROOT).values() and release not in job.pinned(job.ROOT)
            and not job.mounted(release), 'Pinned, mounted or running')
job.require(not os.path.lexists(release / 'node_modules'), 'Already present')
manifest = json.loads((vault / 'manifest.json').read_bytes())
markers = job.markers(release)
job.require(markers and manifest['release'] == name and markers.items() <= manifest.items(),
            'Build or package identity mismatch')
archive = vault / 'node_modules.tar.zst'
job.verify(archive, manifest)
with tempfile.TemporaryDirectory(dir=job.VAULT) as tmp:
    subprocess.run(['tar', '--zstd', '--same-owner', '--numeric-owner', '--same-permissions',
                    '-xf', archive, '-C', tmp], check=True)
    with job.directory(tmp) as src, job.directory(release) as dst:
        job.require(job.tar_hash(src) == manifest['tar_sha256'], 'Restored tree mismatch')
        job.rename_new(src, 'node_modules', dst, 'node_modules')
        os.fsync(dst)
PY
)
```

Verify the restored dependencies and permissions before any separate rollback.
Follow the [release runbook](development-staging-production.md), including
the Warehouse stock timer rollback requirement. Release the lock before
calling another helper that acquires it.

Linux tests use isolated fixtures and real tar/zstd. Run
`python3 -m unittest discover -s tests -p 'test_release_archive.py' -v`.
