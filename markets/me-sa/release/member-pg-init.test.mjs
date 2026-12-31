// Source contract only. Never run the initializer, Docker, a shell or a database here.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

const script=await readFile(new URL('member-pg-init.sh',import.meta.url),'utf8')
function block(name){
  const start="<<'"+name+"'\n"
  assert.equal(script.split(start).length,2)
  return script.split(start)[1].split('\n'+name+'\n')[0].split('\n')
}

test('initialization is restricted to the dedicated non-root identity, offline Docker and fresh writable mounts',()=>{
  assert.ok(script.startsWith('#!/bin/sh\n'))
  assert.ok(!script.includes('\r'))
  const before=script.slice(0,script.indexOf('"$bin/initdb"'))
  for(const gate of ['set -euC','umask 077','[ "$#" -eq 0 ]','[ -f /.dockerenv ]',
    '[ "$(id -u)" = 25431 ]','[ "$(id -g)" = 25431 ]','[ "$(id -un)" = postgres ]',
    '[ "$(ls -A /sys/class/net)" = lo ]','/proc/self/mountinfo','mount_mode / ro',
    'mount_mode /tmp rw tmpfs','mount_mode "$dir" rw','empty_mount "$data" 700','empty_mount "$socket" 755',
    'stat -c %u:%g:%a','25431:25431:','realpath -e','-mindepth 1 -maxdepth 1 -printf x -quit',
    'data=/var/lib/postgresql/data','socket=/run/qiyu-sa-member-pg','bin=/usr/lib/postgresql/16/bin',
    'postgres (PostgreSQL) 16.'])assert.ok(before.includes(gate),gate)
  assert.doesNotMatch(script,/\b(?:rm|rmdir|unlink|truncate|chmod|chown|sudo|su|curl|wget|eval|docker)\s/)
})

test('initdb checksums, fail-preserving files and a durable bounded socket-only cluster are explicit',()=>{
  for(const setting of ['--username=postgres','--encoding=UTF8','--locale=C','--data-checksums','--no-clean',
    '--auth-local=peer','--auth-host=scram-sha-256','>>"$data/postgresql.conf"'])assert.ok(script.includes(setting),setting)
  assert.doesNotMatch(script,/--no-sync|--auth(?:-host|-local)?=trust|--no-fsync/)
  const config=block('MEMBER_CONFIG')
  for(const line of ["listen_addresses = ''",'port = 5432',"unix_socket_directories = '/run/qiyu-sa-member-pg'",
    'unix_socket_permissions = 0777',"hba_file = '/var/lib/postgresql/data/member_hba.conf'",
    "ident_file = '/var/lib/postgresql/data/member_ident.conf'","password_encryption = 'scram-sha-256'",
    'shared_buffers = 32MB','max_connections = 24','max_wal_size = 128MB','min_wal_size = 32MB',
    'fsync = on','full_page_writes = on','synchronous_commit = on',"log_statement = 'none'",
    "log_min_error_statement = 'panic'",'log_duration = off','log_min_duration_statement = -1',
    'log_min_duration_sample = -1','log_parameter_max_length = 0','log_parameter_max_length_on_error = 0'])
    assert.ok(config.includes(line),line)
  assert.equal(new Set(config.map(line=>line.split(' = ')[0])).size,config.length)
})

test('only postgres/root peer administrators and the four SCRAM member roles are admitted',()=>{
  assert.deepEqual(block('MEMBER_IDENT'),['member_admin postgres postgres','member_admin root postgres'])
  assert.deepEqual(block('MEMBER_HBA'),[
    'local postgres,qiyu_sa_member postgres peer map=member_admin',
    'local qiyu_sa_member sa_identity,sa_app,sa_ops,sa_worker scram-sha-256',
    'local replication all reject','local all all reject','host replication all all reject','host all all all reject'])
})

test('only the temporary child is stopped and only an empty member database is created',()=>{
  const start=script.indexOf('"$bin/postgres" -D "$data" &')
  const create=script.indexOf('"$bin/createdb"')
  assert.ok(start>script.indexOf('trap finish EXIT')&&create>start)
  for(const condition of ['postmaster=$!','kill -TERM "$postmaster"','wait "$postmaster"',
    'trap ', 'HUP INT TERM','"$data/postmaster.pid"','"$socket/.s.PGSQL.5432"','--maintenance-db=postgres',
    '--owner=postgres','--template=template0','--no-password','qiyu_sa_member','SA_MEMBER_PG_INITIALIZED'])
    assert.ok(script.includes(condition),condition)
  assert.ok(script.lastIndexOf('stop_private')>create)
  assert.ok(script.indexOf('SA_MEMBER_PG_INITIALIZED')>script.lastIndexOf('stop_private'))
  assert.match(script,/pg_catalog\.pg_database where datname=current_database\(\)\s+and datcollate='C' and datctype='C'/)
  assert.doesNotMatch(script,/current_setting\('lc_collate'\)/)
  assert.doesNotMatch(script,/\b(?:pkill|killall|pg_ctl|PGPASSWORD|CREATE\s+(?:TABLE|ROLE|SCHEMA)|DROP\s+\w+|ALTER\s+\w+)\b/i)
})
