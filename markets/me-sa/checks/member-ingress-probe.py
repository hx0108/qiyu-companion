"""Single-use transport check. Run from stdin with python3 -I -B -u -.

READY is private to the controlling process. Never log the transport stream.
No HTTP, site configuration or database. Only --ssh-issued reads the dedicated
SA leaf, before dropping privileges. It never opens the ACME account key.
"""
import base64
import grp
import hmac
import ipaddress
import os
import pwd
import re
import resource
import signal
import socket
import ssl
import stat
import subprocess
import sys
import time
from contextlib import ExitStack

HOST = 'me.qualisense.top'
PORT = 18443
IDENTITY = 25432
REQUEST = b'QIYU-SA-LINK-45\n'
RESPONSE = b'QIYU-SA-OK-45\n'
PHASE = 'INPUT'


def require(condition):
    if not condition:
        raise ValueError


def timeout(*_):
    raise TimeoutError


def addresses(mode):
    if mode == '--loopback':
        return '127.0.0.1', '127.0.0.1'
    require(mode == '--ssh-verified' and os.geteuid() == os.getuid() == 0)
    source, port, target, server_port = os.environ['SSH_CONNECTION'].split()
    require(target == '104.233.148.6' and server_port == '61436')
    peer = ipaddress.IPv4Address(source)
    require(str(peer) == source and peer.is_global and not peer.is_multicast and source != target)
    require(port.isascii() and port.isdigit() and 1 <= int(port) <= 65535)
    # The controller also checks for live processes before invoking this program.
    for lookup in (pwd.getpwuid, grp.getgrgid):
        try:
            lookup(IDENTITY)
        except KeyError:
            continue
        raise ValueError
    os.setgroups([])
    os.setresgid(IDENTITY, IDENTITY, IDENTITY)
    os.setresuid(IDENTITY, IDENTITY, IDENTITY)
    require(not os.getgroups() and os.getresuid() == os.getresgid() == (IDENTITY,) * 3)
    with open('/proc/self/status', encoding='ascii') as status:
        caps = dict(line.split(':', 1) for line in status if line.startswith('Cap'))
    require(all(int(caps[key], 16) == 0 for key in ('CapInh', 'CapPrm', 'CapEff', 'CapAmb')))
    return target, source


def openssl(*args, descriptors=(), data=None):
    result = subprocess.run(['/usr/bin/openssl', *args], pass_fds=descriptors,
                            input=data if data is not None else b'', stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, check=True, timeout=4, cwd='/',
                            env={'LC_ALL': 'C', 'HOME': '/nonexistent', 'OPENSSL_CONF': '/dev/null',
                                 'RANDFILE': '/dev/null', 'PATH': '/usr/bin:/bin'})
    return result.stdout


def client_leaf(encoded):
    require(0 < len(encoded) <= 16384)
    pem = base64.b64decode(encoded, validate=True).strip() + b'\n'
    require(re.fullmatch(rb'-----BEGIN CERTIFICATE-----\n[A-Za-z0-9+/=\n]+-----END CERTIFICATE-----\n', pem))
    # Require a canonical single leaf. Check its own signature and the two
    # client-only extensions before admitting it as the sole trust anchor.
    der = openssl('x509', '-outform', 'DER', data=pem)
    require(ssl.DER_cert_to_PEM_cert(der).encode('ascii') == pem)
    summary = openssl('x509', '-noout', '-ext', 'basicConstraints,extendedKeyUsage', data=pem)
    extensions = {name.strip(): value.strip() for name, value in re.findall(
        rb'X509v3 ([^:\n]+):[^\n]*\n([^\n]+)', summary)}
    require(extensions.get(b'Basic Constraints') == b'CA:FALSE')
    require(extensions.get(b'Extended Key Usage') == b'TLS Web Client Authentication')
    with ExitStack() as stack:
        fd = os.memfd_create('client-leaf', os.MFD_CLOEXEC)
        stack.callback(os.close, fd)
        require(os.write(fd, pem) == len(pem))
        os.lseek(fd, 0, os.SEEK_SET)
        openssl('verify', '-no-CAfile', '-no-CApath', '-no-CAstore', '-check_ss_sig',
                '-purpose', 'sslclient', '-trusted', f'/proc/self/fd/{fd}', descriptors=(fd,), data=pem)
    return der, pem.decode('ascii')


def issued_context():
    root = '/var/lib/qiyu-sa-acme'
    require(os.getuid() == os.geteuid() == 0 and os.path.realpath(root) == root)
    folder = os.lstat(root)
    require(stat.S_ISDIR(folder.st_mode) and stat.S_IMODE(folder.st_mode) == 0o700
            and folder.st_uid == folder.st_gid == 0)
    cert, key = root + '/chain.pem', root + '/site.key'
    for path in (cert, key):
        entry = os.lstat(path)
        require(stat.S_ISREG(entry.st_mode) and stat.S_IMODE(entry.st_mode) == 0o600
                and entry.st_uid == entry.st_gid == 0 and entry.st_nlink == 1 and 0 < entry.st_size <= 32768)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(cert, key)
    with open(cert, 'rb') as chain:
        leaf = chain.read().split(b'-----END CERTIFICATE-----', 1)[0] + b'-----END CERTIFICATE-----\n'
    require(leaf.startswith(b'-----BEGIN CERTIFICATE-----\n') and b'PRIVATE' not in leaf)
    return context, base64.b64encode(leaf).decode('ascii')


def make_context(trusted, issued=None):
    context = issued[0] if issued else ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = context.maximum_version = ssl.TLSVersion.TLSv1_3
    context.verify_mode = ssl.CERT_REQUIRED
    context.load_verify_locations(cadata=trusted)
    context.num_tickets = 0
    context.options |= ssl.OP_NO_TICKET
    context.sni_callback = lambda _, name, __: None if name == HOST else ssl.ALERT_DESCRIPTION_UNRECOGNIZED_NAME
    if issued:
        return context, issued[1]
    with ExitStack() as stack:
        key = os.memfd_create('link-key', os.MFD_CLOEXEC)
        stack.callback(os.close, key)
        cert = os.memfd_create('link-leaf', os.MFD_CLOEXEC)
        stack.callback(os.close, cert)
        key_path, cert_path = f'/proc/self/fd/{key}', f'/proc/self/fd/{cert}'
        openssl('req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
                '-nodes', '-x509', '-days', '1', '-subj', '/CN=' + HOST,
                '-addext', 'basicConstraints=critical,CA:FALSE', '-addext', 'extendedKeyUsage=serverAuth',
                '-addext', 'subjectAltName=DNS:' + HOST, '-keyout', key_path, '-out', cert_path,
                descriptors=(key, cert))
        context.load_cert_chain(cert_path, key_path)
        pem = os.pread(cert, 8192, 0)
        require(pem.startswith(b'-----BEGIN CERTIFICATE-----\n') and pem.endswith(b'-----END CERTIFICATE-----\n'))
        return context, base64.b64encode(pem).decode('ascii')


def main():
    global PHASE
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    os.umask(0o077)
    require(sys.platform == 'linux' and sys.flags.isolated and sys.dont_write_bytecode and len(sys.argv) == 3)
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(12)
    PHASE = 'IDENTITY'
    issued = issued_context() if sys.argv[1] == '--ssh-issued' else None
    target, source = addresses('--ssh-verified' if issued else sys.argv[1])
    PHASE = 'LEAF'
    peer_der, trusted = client_leaf(sys.argv[2])
    PHASE = 'CONTEXT'
    context, public = make_context(trusted, issued)
    PHASE = 'BIND'
    deadline = time.monotonic() + 15
    signal.setitimer(signal.ITIMER_REAL, 15)
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        # Only the local rejection suite starts again during its own TIME_WAIT.
        # Keep exclusive, non-reused binding for the single remote probe.
        if sys.argv[1] == '--loopback':
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        listener.bind((target, PORT))
        require(listener.getsockname() == (target, PORT))
        listener.listen(1)
        PHASE = 'ACCEPT'
        print('READY ' + public, flush=True)
        listener.settimeout(deadline - time.monotonic())
        conn, address = listener.accept()
    # The listening descriptor has closed even for a wrong-source connection.
    with conn:
        PHASE = 'SOURCE'
        require(address[0] == source)
        PHASE = 'HANDSHAKE'
        conn.settimeout(deadline - time.monotonic())
        with context.wrap_socket(conn, server_side=True) as secure:
            require(secure.version() == 'TLSv1.3' and not secure.session_reused)
            require(hmac.compare_digest(secure.getpeercert(binary_form=True), peer_der))
            PHASE = 'FRAME'
            received = b''
            while len(received) < len(REQUEST):
                secure.settimeout(deadline - time.monotonic())
                part = secure.recv(len(REQUEST) + 1 - len(received))
                require(part and REQUEST.startswith(received + part))
                received += part
            require(received == REQUEST and not secure.pending())
            secure.settimeout(deadline - time.monotonic())
            secure.sendall(RESPONSE)
    signal.alarm(0)
    print('PASS', flush=True)


if __name__ == '__main__':
    try:
        main()
    except BaseException:
        signal.alarm(0)
        try:
            print('REFUSED ' + PHASE, flush=True)
        finally:
            os._exit(2)
