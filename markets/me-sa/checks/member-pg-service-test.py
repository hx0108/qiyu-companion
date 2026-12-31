"""Local tests only. Do not connect to any database or daemon."""
import hashlib
import re
import runpy
import unittest
from pathlib import Path

service = runpy.run_path(str(Path(__file__).resolve().parents[1]/'release/member-pg-service.py'))
Rejected = service['Rejected']
control = """Database system identifier:           7123456789012345678
Database cluster state:               shut down
Data page checksum version:           1"""
digest = hashlib.sha256(b'7123456789012345678').hexdigest()


class Startup(unittest.TestCase):
    def test_only_a_clean_checksumming_cluster_has_an_identity(self):
        identity = service['control_identity']
        self.assertEqual(identity(control), digest)
        for bad in [control.replace('shut down', 'in production'), control.replace('shut down', 'shut down in recovery'),
                    control[:-1]+'0', control+'\n'+control, 'WARNING\n'+control, control.replace('71', '-1')]:
            with self.assertRaises(Rejected):
                identity(bad)

    def test_only_one_matching_readiness_row_is_accepted(self):
        accept = service['ready']
        row = 'QIYU_SA_PG_READY '+digest
        self.assertTrue(accept(row, digest))
        for bad in ['', row+'\n'+row, row+'9', row.upper(), 't', row.replace(digest, '0'*64)]:
            self.assertFalse(accept(bad, digest))

    def test_foreign_container_cannot_be_stopped(self):
        op = service['owner']
        ident, tag, name, image = '1'*64, '2'*24, 'private-pg', 'sha256:'+'3'*64
        record = {'Id':ident, 'Image':image, 'Name':'/'+name,
                  'Config':{'Labels':{service['LABEL']:tag}}}
        self.assertTrue(op(record, ident, tag, name, image))
        for attr, value in [('Id', ident[:12]),('Name','/different'),('Image','other'),('Config',{'Labels':{}})]:
            self.assertFalse(op({**record,attr:value},ident,tag,name,image))
        self.assertFalse(op(record, ident, 'not-me', name, image))

    def test_no_initialization_authorization_or_destructive_recovery_operations(self):
        path = Path(service['__file__'])
        self.assertNotRegex(path.read_text(), r'\b(initdb|createdb|dropdb|pg_resetwal|rmtree|unlink|--apply|--new-closed-only)\b')
        sql = path.with_name('member-pg-ready.sql').read_text().lower()
        self.assertIn('read only;',sql)
        self.assertNotRegex(sql,r'\b(insert|update|delete|truncate|grant|revoke|alter|commit)\b')
        self.assertTrue(sql.rstrip().endswith('rollback;'))


if __name__ == '__main__':
    unittest.main()
