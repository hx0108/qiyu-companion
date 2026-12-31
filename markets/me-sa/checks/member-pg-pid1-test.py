"""Guard-rail tests for a transient service check. Never connect to systemd or PG."""
import hashlib
import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

base=Path(__file__).resolve().parents[1]
api=runpy.run_path(str(base/'checks/member-pg-pid1.py'))
unit=(base/'release'/api['UNIT']).read_text(encoding='ascii')
settings=api['settings']


class Pid1(unittest.TestCase):
    def test_service_requires_the_exact_installed_profile(self):
        data=(base/'release/member-service-identity.conf').read_bytes().replace(b'\r\n',b'\n')
        self.assertIn('DynamicUser=yes',api['profile_fields'](data))
        for bad in [data.replace(b'yes',b'no'),data+b'User=root\n',data[:-10]]:
            with self.assertRaisesRegex(RuntimeError,'PROFILE'):
                api['profile_fields'](bad)

    def test_socket_test_connects_without_authenticating_or_sending_data(self):
        script=api['SOCKET_JS']
        self.assertIn('createConnection({path})',script)
        self.assertIn('assert.equal(client.bytesWritten,0)',script)
        self.assertNotRegex(script,r'\.(write|end|send|query)\(')
        self.assertIn('process.getgroups()',script)
        self.assertIn('verifyCredentialMount(',script)

    def test_identical_to_offline_supervisor_and_configuration(self):
        for name,pin in api['HASHES'].items():
            if '/' not in name and name in ('passwd','group'):
                continue
            data=(base/'release'/Path(name).name).read_bytes()
            self.assertEqual(hashlib.sha256(data.replace(b'\r\n',b'\n')).hexdigest(),pin,name)

    def test_reject_duplicate_or_unsafe_settings(self):
        for bad in [unit+'\nRestart=always',unit.replace('Type=notify','Type=simple'),
                    unit.replace('Restart=no','Restart=on-failure'),unit.replace('Requisite=', 'Requires='),
                    unit.replace('AF_UNIX','AF_INET'),unit.replace('Preserve=yes','Preserve=no')]:
            with self.assertRaises((KeyError,RuntimeError)):
                settings(bad)

    def test_probe_never_invokes_pg_and_both_modes_are_bounded(self):
        for probe in (True,False):
            flags=api['arguments'](settings(unit),'qiyu-sa-pid1-047.service',probe)
            self.assertIn('--collect',flags)
            self.assertIn('--property=RuntimeMaxSec=120s',flags)
            self.assertIn('--property=Requisite=docker.service',flags)
            self.assertNotIn('--property=Requires=docker.service',flags)
            self.assertEqual('--serve' in flags,not probe)
            self.assertEqual('--wait' in flags,probe)
            self.assertEqual('--pipe' in flags,probe)

    def test_only_recorded_invocation_can_be_stopped(self):
        f=api['stop_owned']
        name='qiyu-sa-pid1-047.service'
        cmd=Mock()
        with patch.dict(f.__globals__,{'properties':lambda _: {'InvocationID':'9'*32},'command':cmd}):
            for own in ['','f'*32,'9'*16]:
                with self.assertRaisesRegex(RuntimeError,'OTHER_INSTANCE'):
                    f(name,own)
            cmd.assert_not_called()
            f(name,'9'*32)
            cmd.assert_called_once_with(['/usr/bin/systemctl','stop',name],325)

    def test_only_one_clean_checksum_summary_counts(self):
        for text in ['','Bad checksums: 1','Bad checksums: 0\nBad checksums: 1','Bad checksums: 0\nBad checksums: 0']:
            with self.assertRaisesRegex(RuntimeError,'CHECKSUM'):
                api['cold_pages']({'docker':lambda *a,**k: text,'DATA':'/data','BIN':'/pg/',
                                   'ENV':['env'],'mount':lambda *a: []},Mock(base=[],names=[]))


if __name__=='__main__':
    unittest.main(verbosity=2)
