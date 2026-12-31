"""Isolated tests of the member-only identity installer. No actual system unit or account changes."""
import os
import runpy
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

release=Path(__file__).resolve().parents[1]/'release'
config=(release/'member-service-identity.conf').read_bytes()
op=runpy.run_path(str(release/'member-service-identity.py'))


class Profile(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='qiyu-sa-id048-')
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)
        self.root.chmod(0o755)
        self.folder=self.root/op['FOLDER']
        self.path=self.folder/op['FILE']

    def test_named_unprivileged_identity_only(self):
        self.assertEqual(config,op['DATA'])
        self.assertEqual(config.splitlines(),[b'[Service]',b'DynamicUser=yes',b'RemoveIPC=yes',
            b'SupplementaryGroups=',b'InaccessiblePaths=-/run/docker.sock'])
        unit=(release/op['UNIT']).read_text()
        self.assertEqual([x for x in unit.splitlines() if x.startswith(('User=','Group='))],
                         ['User=qiyu-sa-member','Group=qiyu-sa-member'])

    def test_new_install_then_idempotent_readonly_check(self):
        self.assertEqual(op['status'](self.root),'NEW')
        self.assertEqual(op['install'](self.root),'INSTALLED')
        before=self.path.stat().st_ctime_ns
        self.assertEqual(op['install'](self.root),'MATCH')
        self.assertEqual(before,self.path.stat().st_ctime_ns)
        self.assertEqual(self.path.read_bytes(),config)
        self.assertEqual(list(self.root.iterdir()),[self.folder])
        self.assertEqual(self.path.stat().st_mode&0o777,0o644)

    def test_no_replacement_of_unknown_tree_or_symlinks(self):
        other=self.root/'other'
        other.mkdir()
        self.folder.symlink_to(other,target_is_directory=True)
        with self.assertRaises(RuntimeError):
            op['install'](self.root)
        self.assertEqual(list(other.iterdir()),[])

    def test_no_repair_of_partial_or_conflicting_install(self):
        self.folder.mkdir(mode=0o755)
        with self.assertRaises(RuntimeError):
            op['install'](self.root)
        self.path.write_bytes(b'[Service]\nDynamicUser=no\n')
        with self.assertRaises(RuntimeError):
            op['install'](self.root)
        self.assertEqual(self.path.read_bytes(),b'[Service]\nDynamicUser=no\n')

    def test_no_accidental_adoption_of_existing_service(self):
        (self.root/op['UNIT']).write_bytes(b'')
        with self.assertRaises(RuntimeError):
            op['install'](self.root)
        self.assertFalse(self.folder.exists())

    def test_mode_group_and_hardlinks(self):
        op['install'](self.root)
        self.path.chmod(0o666)
        with self.assertRaises(RuntimeError):
            op['install'](self.root)
        self.path.chmod(0o644)
        os.link(self.path,self.root/'alias')
        with self.assertRaises(RuntimeError):
            op['install'](self.root)

    def test_static_identity_is_never_a_fallback(self):
        for backend,symbol in [('pwd','getpwnam'),('grp','getgrnam')]:
            with patch.object(op[backend],symbol,return_value=object()):
                with self.assertRaisesRegex(RuntimeError,'OCCUPIED'):
                    op['unused']()


if __name__=='__main__':
    if sys.platform!='linux' or os.geteuid()!=0 or 'microsoft' not in os.uname().release.lower():
        raise SystemExit('WSL_ONLY')
    unittest.main(verbosity=2)
