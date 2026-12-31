// Operator-side only. These fragments leave service execution, TLS descriptors,
// bind mounts and credentials to the existing units and their earlier drop-ins.
export function memberPgUnits(){
  if(arguments.length!==0)throw Error('MEMBER_PG_UNITS')
  const dependency=['BindsTo=qiyu-sa-member-pg.service','After=qiyu-sa-member-pg.service']
  return Object.freeze({
    'qiyu-sa-member.service.d/30-database.conf':['[Unit]',...dependency,''].join('\n'),
    // A normal socket runs before sockets.target, while the database runs
    // after basic.target. Retain sysinit/shutdown ordering without that cycle.
    'qiyu-sa-member-tls.socket.d/30-database.conf':[
      '[Unit]','DefaultDependencies=no','After=sysinit.target',
      'Before=shutdown.target','Conflicts=shutdown.target',...dependency,''
    ].join('\n')
  })
}
