"""Linux filesystem tests. All application, proc and archive data is synthetic."""
import fcntl
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'deploy/digitalocean'))
import archive_release_dependencies as job


@unittest.skipUnless(sys.platform == 'linux' and shutil.which('zstd'), 'requires Linux and zstd')
class ArchiveTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name).resolve()
        self.root = self.base / 'releases'
        self.proc = self.base / 'proc'
        self.vault = self.base / 'vault'
        self.lock = self.base / 'lock'
        self.config = self.base / 'units'
        for path in [self.root, self.proc / 'self', self.vault, self.config]:
            path.mkdir(mode=0o700, parents=True)
        (self.proc / 'self/mountinfo').write_text('')
        self.now = int(time.time()) + 40 * 86400
        for idx in range(6):
            self.release(idx)
        self.current = self.root / 'current'
        self.previous = self.root / 'previous'
        self.current.symlink_to(self.path(1))
        self.previous.symlink_to(self.path(2))
        self.old = self.path(0)
        self.tree = self.old / 'node_modules'
        self.dest = self.vault / self.old.name
        for p in [
            patch.multiple(job, ROOT=self.root, VAULT=self.vault, PROC=self.proc, LOCK=self.lock,
                           CONFIG=[self.config]),
            patch.object(job, 'app_pid', return_value='12'),
            patch.object(job, 'busy', return_value=False),
            patch.object(job, 'RESERVE', 0),
            patch.object(job.pwd, 'getpwnam', return_value=type('User', (), {'pw_uid': os.getuid()})),
            patch.object(job.time, 'time', return_value=self.now),
        ]:
            p.start()
            self.addCleanup(p.stop)

    def path(self, idx):
        return self.root / f'{idx:012x}-production'

    def release(self, idx):
        d = self.path(idx)
        tree = d / 'node_modules'
        (tree / '.bin').mkdir(parents=True)
        (d / '.next').mkdir()
        for f in [d / 'package.json', d / 'package-lock.json', tree / '.package-lock.json']:
            f.write_text('{"name":"roove-bi"}')
        marker = d / '.next/BUILD_ID'
        marker.write_text(f'build-{idx}')
        stamp = self.now - (39 - idx) * 86400
        os.utime(marker, (stamp, stamp))
        (d / '.env.local').write_text('outside')
        (tree / 'binary').write_bytes(b'content' * 500)
        (tree / 'binary').chmod(0o755)
        os.link(tree / 'binary', tree / 'hardlink')
        (tree / '.bin/tool').symlink_to('../binary')
        return d

    def test_dry_run_apply_real_restore_and_idempotence(self):
        self.assertEqual(job.run()['status'], 'would-archive')
        self.assertFalse(list(self.vault.iterdir()))
        before = (self.tree / 'binary').read_bytes()
        self.assertEqual(job.run(True)['status'], 'archived')
        self.assertFalse(self.tree.exists())
        self.assertEqual((self.old / '.env.local').read_text(), 'outside')
        for i in range(1, 6):
            self.assertTrue((self.path(i) / 'node_modules/binary').exists())
        meta = json.loads((self.dest / 'manifest.json').read_text())
        archive = self.dest / 'node_modules.tar.zst'
        job.verify(archive, meta)
        self.assertEqual(meta['release'], self.old.name)
        self.assertEqual(meta['lock_sha256'], job.digest(self.old / 'package-lock.json'))
        restore = self.base / 'test-restore'
        restore.mkdir()
        subprocess.run(['tar', '--zstd', '--same-permissions', '-xf', archive, '-C', restore], check=True)
        restored = restore / 'node_modules'
        self.assertEqual(list(restore.iterdir()), [restored])
        self.assertEqual((restored / '.bin/tool').read_bytes(), before)
        self.assertTrue((restored / 'hardlink').samefile(restored / 'binary'))
        self.assertTrue((restored / 'binary').stat().st_mode & 0o111)
        with job.directory(restore) as fd:
            self.assertEqual(job.tar_hash(fd), meta['tar_sha256'])
        self.assertEqual(job.run(True)['status'], 'nothing-eligible')
        restored.rename(self.tree)
        self.assertEqual(job.run(True)['status'], 'nothing-eligible')
        self.assertTrue(self.tree.exists())

    def test_one_per_run_and_legacy_names(self):
        self.old.rename(self.root / 'abcdef12-20260915-110000')
        self.release(6)
        self.assertEqual(job.run(True)['release'], 'abcdef12-20260915-110000')
        self.assertTrue((self.path(3) / 'node_modules').exists())
        self.assertEqual(job.run()['release'], self.path(3).name)

    def test_lock_busy_or_server_pressure(self):
        with self.lock.open('w') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            self.assertEqual(job.run(True)['reason'], 'maintenance-lock-busy')
        with patch.object(job, 'busy', return_value=True):
            self.assertEqual(job.run(True)['reason'], 'resource-pressure')
        self.assertTrue(self.tree.exists())

    def test_alias_and_service_pins(self):
        alias = self.root / 'next'
        alias.symlink_to(self.old)
        self.assertEqual(job.run(True)['status'], 'nothing-eligible')
        alias.unlink()
        (self.config / 'test.service').write_text(f'WorkingDirectory={self.old}\n')
        self.assertEqual(job.run(True)['status'], 'nothing-eligible')
        self.previous.unlink()
        with self.assertRaises(RuntimeError):
            job.run(True)
        self.assertTrue(self.tree.exists())

    def test_process_inventory_including_open_file(self):
        pid = self.proc / '42'
        (pid / 'fd').mkdir(parents=True)
        for f in ['cmdline', 'maps']:
            (pid / f).write_bytes(b'')
        for f in ['cwd', 'exe', 'fd/5', 'cmdline', 'maps']:
            with self.subTest(f=f):
                entry = pid / f
                if f in ('cmdline', 'maps'):
                    entry.write_bytes(os.fsencode(self.tree))
                else:
                    entry.symlink_to(self.tree / 'binary')
                self.assertEqual(job.run(True)['status'], 'nothing-eligible')
                entry.unlink()
                if f in ('cmdline', 'maps'):
                    entry.write_bytes(b'')

    def test_reject_unsafe_or_recent_tree(self):
        bad = self.tree / 'bad'
        for kind in ['absolute', 'escape', 'fifo', 'external-hardlink', 'recent']:
            with self.subTest(kind=kind):
                if kind == 'absolute':
                    bad.symlink_to(self.tree / 'binary')
                elif kind == 'escape':
                    bad.symlink_to('../.env.local')
                elif kind == 'fifo':
                    os.mkfifo(bad)
                elif kind == 'external-hardlink':
                    os.link(self.old / '.env.local', bad)
                else:
                    bad.touch()
                    os.utime(bad, (self.now, self.now))
                self.assertEqual(job.run(True)['status'], 'nothing-eligible')
                bad.unlink()
        (self.proc / 'self/mountinfo').write_text(f'1 2 3 / {self.tree}/nested rw\n')
        self.assertEqual(job.run(True)['status'], 'nothing-eligible')
        self.assertFalse(list(self.vault.iterdir()))

    def test_unknown_name_symlink_staging_and_opt_out(self):
        pin = self.old / '.keep-node-modules'
        pin.touch()
        self.assertEqual(job.run(True)['status'], 'nothing-eligible')
        pin.unlink()
        staging = self.base / 'roove-bi-staging'
        self.tree.rename(staging)
        self.tree.symlink_to(staging)
        self.assertEqual(job.run(True)['status'], 'nothing-eligible')
        self.tree.unlink()
        staging.rename(self.tree)
        self.old.rename(self.root / 'backup')
        self.assertEqual(job.run(True)['status'], 'nothing-eligible')

    def test_archive_corruption_never_detaches(self):
        verify = job.verify

        def corrupt(a, meta):
            a.write_bytes(b'truncated')
            verify(a, meta)
        with patch.object(job, 'verify', side_effect=corrupt), self.assertRaises(RuntimeError):
            job.run(True)
        self.assertTrue(self.tree.exists())
        self.assertFalse(list(self.vault.iterdir()))

    def test_compressor_failure_leaves_source(self):
        with patch.object(job, 'tar_hash', side_effect=OSError('no space')), self.assertRaises(OSError):
            job.run(True)
        self.assertTrue(self.tree.exists())
        self.assertFalse(list(self.vault.iterdir()))

    def test_change_during_quarantine_restores_without_deletion(self):
        original = job.tar_hash

        def changed(fd, target=None):
            if target is None:
                self.previous.unlink()
                self.previous.symlink_to(self.old)
            return original(fd, target)
        with patch.object(job, 'tar_hash', side_effect=changed), self.assertRaises(RuntimeError):
            job.run(True)
        self.assertTrue(self.tree.exists())
        self.assertTrue((self.dest / 'manifest.json').exists())
        self.assertFalse((self.old / job.PENDING).exists())

    def test_content_changed_after_publish_is_restored(self):
        original = job.publish

        def modified(*args):
            original(*args)
            (self.tree / 'binary').write_bytes(b'changed' * 500)
        with patch.object(job, 'publish', side_effect=modified), self.assertRaises(RuntimeError):
            job.run(True)
        self.assertEqual((self.tree / 'binary').read_bytes(), b'changed' * 500)

    def test_interrupted_run_and_vault_permissions_block_further_work(self):
        for p in (self.old / job.PENDING, self.vault / '.writing-test'):
            p.mkdir()
            with self.assertRaises(RuntimeError):
                job.run(True)
            p.rmdir()
        self.vault.chmod(0o755)
        with self.assertRaises(RuntimeError):
            job.run(True)
        self.assertTrue(self.tree.exists())

    def test_nested_alias_and_pinned_during_archive(self):
        link = self.root / 'nested'
        link.symlink_to(self.tree / '.bin')
        self.assertEqual(job.run(True)['status'], 'nothing-eligible')
        link.unlink()
        original = job.publish

        def pin(*args):
            original(*args)
            (self.old / '.keep-node-modules').touch()
        with patch.object(job, 'publish', side_effect=pin), self.assertRaises(RuntimeError):
            job.run(True)
        self.assertTrue(self.tree.exists())

    def test_dependencies_must_be_unchanged_for_more_than_21_days(self):
        cutoff = self.now - 21 * 86400
        binary = self.tree / 'binary'
        for offset in (1, 0):
            os.utime(binary, (cutoff + offset, cutoff + offset))
            self.assertEqual(job.run(True)['status'], 'nothing-eligible')
            self.assertTrue(binary.exists())
            self.assertFalse(list(self.vault.iterdir()))
        os.utime(binary, (cutoff - 1, cutoff - 1))
        candidate = job.run()
        self.assertEqual(candidate['status'], 'would-archive')
        self.assertEqual(candidate['release'], self.old.name)
        self.assertEqual(job.run(True)['status'], 'archived')
        self.assertFalse(self.tree.exists())
        self.assertTrue((self.previous / 'node_modules').exists())
        self.assertTrue((self.current / 'node_modules').exists())

    def test_reject_age_boundary_and_new_build(self):
        # A newly dated build displaces index 3 from the three newest releases.
        (self.root / "spare").symlink_to(self.path(3))
        cutoff = self.now - job.AGE
        for marker in (self.tree / 'binary', self.old / '.next/BUILD_ID', self.old / 'package-lock.json'):
            stamp = marker.stat().st_mtime
            os.utime(marker, (cutoff, cutoff))
            self.assertEqual(job.run(True)['status'], 'nothing-eligible')
            os.utime(marker, (stamp, stamp))
        self.assertEqual(job.run()['status'], 'would-archive')

    def test_publication_collision_and_low_space_preserve_source(self):
        with patch.object(job, 'RESERVE', 10**18), self.assertRaises(RuntimeError):
            job.run(True)
        self.assertTrue(self.tree.exists())
        self.assertTrue((self.dest / 'manifest.json').is_file())
        with job.directory(self.vault) as fd, self.assertRaises(FileExistsError):
            (self.vault / 'other').mkdir()
            job.rename_new(fd, 'other', fd, self.dest.name)

    def test_process_read_failure_aborts(self):
        with patch.object(job, 'process_paths', side_effect=PermissionError), self.assertRaises(PermissionError):
            job.run(True)
        self.assertFalse(list(self.vault.iterdir()))
        self.assertTrue(self.tree.exists())

    def test_race_with_symlink_at_detach_does_not_follow_it(self):
        original = job.detach
        external = self.base / 'outside'
        external.mkdir()
        (external / 'important').touch()

        def replace(*args):
            self.tree.rename(self.old / 'saved')
            self.tree.symlink_to(external)
            original(*args)
        with patch.object(job, 'detach', side_effect=replace), self.assertRaises(RuntimeError):
            job.run(True)
        self.assertTrue((external / 'important').exists())
        self.assertTrue((self.old / 'saved/binary').exists())
