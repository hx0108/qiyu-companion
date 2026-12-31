// Source contract only. The disconnected PostgreSQL 16 drill exercises the shell.
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

const text=await readFile(new URL('member-pg-backup.sh',import.meta.url),'utf8')
const required=(source,items)=>{for(const item of items)assert.ok(source.includes(item),item)}
const ordered=(source,items)=>{
  let at=-1
  for(const item of items){
    const next=source.indexOf(item,at+1)
    assert.ok(next>at,item)
    at=next
  }
}
test('cold copies are closed-only, Linux offline, non-root and use separate fixed mounts',()=>{
  assert.ok(text.startsWith('#!/bin/bash\n')&&!text.includes('\r'))
  required(text,['set -Eeuo pipefail','set -C','umask 077','[[ $# == 1 ]]','--archive-closed','--restore-closed',
    'data=/var/lib/postgresql/data','backup=/backup','proof=/proof','/proc/self/mountinfo',
    '/.dockerenv','/sys/class/net','/proc/self/status','25431','CapEff','CapBnd','realpath -e',
    'check_mounts ro rw','check_mounts rw ro','empty_target "$backup"','empty_target "$data"'])
  assert.doesNotMatch(text,/\b(?:tar|rsync|rm|mv|chmod|chown|sudo|docker|psql|pg_ctl|pg_resetwal|curl|wget|eval|source)\s/)
})
test('the protected preflight binds the PG16 system identifier, checksums and stopped state to zero activity',()=>{
  required(text,['VERIFIED_CLOSED','clusterDigest','"users":0','"invites":0','"sessions":0','"releases":0','"usage":0',
    '0:0:444','0:0:755','closed.json','/usr/lib/postgresql/16/bin','pg_controldata',
    'Database system identifier','Database cluster state','shut down','Data page checksum version',
    'pg_checksums" --check','postmaster.pid','standby.signal','recovery.signal','pg_tblspc','pg_control','PG_VERSION'])
  assert.doesNotMatch(text,/--enable|--disable|--no-sync|--ignore-checksum-failure/)
})
test('a stale closed report or a different clean shutdown must fail before the first archive write',()=>{
  const pair=text.slice(text.indexOf('verify_shutdown_pair()'),text.indexOf('archive_closed()'))
  ordered(pair,['trusted_file "$proof/closed.pair"','digest "$proof/closed.json"','digest "$data/global/pg_control"',
    'QIYU_SA_MEMBER_CLOSED_PAIR_V1','PREFLIGHT=%s','CONTROL=%s','cmp -s - "$proof/closed.pair"'])
  const archive=text.slice(text.indexOf('archive_closed()'),text.indexOf('restore_closed()'))
  ordered(archive,['verify_cluster "$data"','phase=ARCHIVE_PAIR','verify_shutdown_pair',
    '>"$backup/directories"','copy_tree "$data" "$backup/data"','compare_tree "$data"',
    'verify_shutdown_pair','MEMBER_PG_ARCHIVED'])
  // Recovery of a previously sealed archive still relies on its original V1 manifest.
  assert.doesNotMatch(text.slice(text.indexOf('restore_closed()')),/verify_shutdown_pair|closed\.pair/)
})
test('all files are regular private single-link files and inventories come only from the validated tree',()=>{
  required(text,['-xdev','-type f','-type d','-links 1','-perm 0600','-perm 0700','-uid 25431','-gid 25431',
    '-regextype posix-extended','-print0','sort -z','xargs -0','sha256sum --','--no-dereference',
    '--no-clobber','--reflink=never','files.sha256','directories','cmp -s','sync -f'])
  assert.doesNotMatch(text,/sha256sum\s+(?:--check|-c)\b/)
})
test('a pinned off-volume digest and fresh tree checks precede restore writes, then the restored copy is rechecked',()=>{
  const archive=text.slice(text.indexOf('archive_closed()'),text.indexOf('restore_closed()'))
  const restore=text.slice(text.indexOf('restore_closed()'))
  ordered(archive,['empty_target "$backup"','verify_cluster "$data"','copy_tree "$data" "$backup/data"',
    'verify_cluster "$backup/data"','compare_tree "$backup/data"','>"$backup/manifest"','sync -f','MEMBER_PG_ARCHIVED'])
  ordered(restore,['empty_target "$data"','manifest.sha256','closed_report','metadata "$backup/data"',
    'compare_tree "$backup/data"','verify_cluster "$backup/data"','copy_tree "$backup/data" "$data"','verify_cluster "$data"',
    'compare_tree "$data"','sync -f','MEMBER_PG_RESTORED'])
})
