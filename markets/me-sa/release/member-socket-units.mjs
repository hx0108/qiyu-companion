// Offline rendering only. The administrator verifies the signed binding and installs
// these as qiyu-sa-member-tls.socket and qiyu-sa-member.service.d/10-tls.conf.
import {memberDescriptorName,memberSocketPort,validateMemberIngress} from './member-socket.mjs'

export function memberSocketUnits(ingress){
  const {addresses}=validateMemberIngress(ingress)
  const socket=[
    '[Unit]',
    'Description=Qiyu SA member dedicated TLS sockets',
    'RefuseManualStart=yes',
    'StopWhenUnneeded=yes',
    'BindsTo=qiyu-sa-member.service',
    '',
    '[Socket]',
    ...addresses.map(ip=>'ListenStream='+(ip.includes(':')?'['+ip+']':ip)+':'+memberSocketPort),
    'BindIPv6Only=ipv6-only',
    'Accept=no',
    'Service=qiyu-sa-member.service',
    'FileDescriptorName='+memberDescriptorName,
    ''
  ].join('\n')
  // Preserve the original service sandbox. systemd expands the three arguments
  // before env -i discards everything else; env then execs Node in the same PID.
  const dropIn=[
    '[Unit]',
    'BindsTo=qiyu-sa-member-tls.socket',
    'After=qiyu-sa-member-tls.socket',
    'StartLimitIntervalSec=infinity',
    'StartLimitBurst=1',
    '',
    '[Service]',
    'ExecStart=',
    'ExecStart=/usr/bin/env -i LISTEN_PID=${LISTEN_PID} LISTEN_FDS=${LISTEN_FDS} LISTEN_FDNAMES=${LISTEN_FDNAMES} '+
      '/usr/bin/node /opt/qiyu-sa-member/release/member-start.mjs',
    ''
  ].join('\n')
  return Object.freeze({socket,dropIn})
}
