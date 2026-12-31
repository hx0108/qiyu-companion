#!/bin/sh
# Called only by a non-root, offline, transient Ubuntu systemd unit with PrivateTmp.
set -eu
test "$(id -u)" != 0
test -n "${CREDENTIALS_DIRECTORY:-}"
test "$(ls /sys/class/net)" = lo
test -r "$CREDENTIALS_DIRECTORY/member.json"
test -r "$CREDENTIALS_DIRECTORY/tls.key"
work=$(mktemp -d /tmp/qiyu-sa-check.XXXXXXXX)
archive="$1/node-v22.16.0-linux-x64.tar.xz"
printf '%s  %s\n' f4cb75bb036f0d0eddf6b79d9596df1aaab9ddccd6a20bf489be5abe9467e84e "$archive" | sha256sum --check --status
tar -xJf "$archive" -C "$work" --strip-components=2 node-v22.16.0-linux-x64/bin/node
install -m 0644 "$2/release/qiyu-sa-member.service" "$work/qiyu-sa-member.service"
systemd-analyze verify --man=no "$work/qiyu-sa-member.service"
echo 'PASS systemd-analyze verify regular unit mode 0644'
cd "$2"
"$work/node" --input-type=module -e '
import {memberSocketUnits} from "./release/member-socket-units.mjs"
import {writeFileSync,mkdirSync} from "node:fs"
const base=process.argv[1],folder=base+"/qiyu-sa-member.service.d"
mkdirSync(folder)
const {socket,dropIn}=memberSocketUnits({mode:"SYSTEMD_TLS_V1",addresses:["127.0.0.1","::1"]})
writeFileSync(base+"/qiyu-sa-member-tls.socket",socket,{flag:"wx",mode:0o644})
writeFileSync(folder+"/10-tls.conf",dropIn,{flag:"wx",mode:0o644})
' "$work"
SYSTEMD_UNIT_PATH="$work:" systemd-analyze verify --man=no "$work/qiyu-sa-member.service" "$work/qiyu-sa-member-tls.socket"
echo 'PASS systemd-analyze verify paired socket and drop-in, loopback 18443 only'
cd "$1/runtime/member"
"$work/node" --input-type=module -e '
import {verifyCredentialMount} from "./release/member-start.mjs"
import assert from "node:assert/strict"
assert.equal(process.version,"v22.16.0")
await verifyCredentialMount(process.env.CREDENTIALS_DIRECTORY)
console.log("PASS Ubuntu systemd non-root credential metadata, two synthetic credentials, read-only access, no credential output")
'
# Separate from unit syntax, exercise actual descriptor inheritance under PrivateNetwork.
systemd-socket-activate -l 127.0.0.1:18443 -l '[::1]:18443' --fdname=qiyu-sa-member-tls:qiyu-sa-member-tls \
  "$work/node" --input-type=module -e '
import {memberSocketAddresses} from "./release/member-socket.mjs"
import {takeMemberListeners} from "./src/member-listener.mjs"
const ingress={mode:"SYSTEMD_TLS_V1",addresses:["127.0.0.1","::1"]}
const listeners=takeMemberListeners(memberSocketAddresses(ingress,process.env,process.pid))
await listeners.close()
console.log("PASS systemd-socket-activate inherited PID, labels and two verified 18443 loopback TCP listeners, released")
' >"$work/result" 2>"$work/errors" &
pid=$!
python3 - <<'PY'
import socket,time
for _ in range(80):
    try:
        with socket.create_connection(("127.0.0.1",18443), timeout=.3):
            break
    except ConnectionRefusedError:
        time.sleep(.05)
else:
    raise RuntimeError('ACTIVATION')
PY
wait "$pid" || { tail -8 "$work/errors"; exit 1; }
cat "$work/result"
grep -q '^PASS systemd-socket-activate ' "$work/result"
