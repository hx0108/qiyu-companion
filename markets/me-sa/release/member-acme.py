"""First SA leaf only. Ship over pinned SSH, no DNS writes, no server activation."""
import base64
import datetime as dt
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

import requests
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization as ser
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

HOST = 'me.qualisense.top'
ROOT = Path('/var/lib/qiyu-sa-acme')
CA = 'https://acme-v02.api.letsencrypt.org'
IDENTITY = {'type':'dns','value':HOST}
PEM = ser.Encoding.PEM


class Refuse(Exception):
    pass


def check(condition, category):
    if not condition:
        raise Refuse(category)


def canonical(data):
    return json.dumps(data, sort_keys=True, separators=(',',':')).encode('ascii')


def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode('ascii')


def endpoint(url):
    check(isinstance(url,str) and url.startswith(CA+'/') and len(url)<=1024,'ENDPOINT')
    item=urlsplit(url)
    check(item.netloc=='acme-v02.api.letsencrypt.org' and item.scheme=='https'
          and not item.query and not item.fragment and '..' not in url
          and re.fullmatch('/(?:acme/[A-Za-z0-9_/-]+|directory)',item.path),'ENDPOINT')
    return url


def private(name):
    f=ROOT/name
    s=f.lstat()
    check(stat.S_ISREG(s.st_mode) and stat.S_IMODE(s.st_mode)==0o600 and
          s.st_nlink==1 and s.st_uid==s.st_gid==0 and 0<s.st_size<=65536 and f.resolve()==f,'FILE')
    return f.read_bytes()


def save(name,data):
    check(0<len(data)<=65536,'SIZE')
    with (ROOT/name).open('xb') as f:
        os.fchmod(f.fileno(),0o600)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    check(private(name)==data,'SAVE')


def secret(name,allow_create):
    if not os.path.lexists(ROOT/name):
        check(allow_create,'KEY_MISSING')
        key=ec.generate_private_key(ec.SECP256R1())
        save(name,key.private_bytes(PEM,ser.PrivateFormat.PKCS8,ser.NoEncryption()))
    key=ser.load_pem_private_key(private(name),password=None)
    check(isinstance(key,ec.EllipticCurvePrivateKey) and key.curve.name=='secp256r1','KEY_TYPE')
    return key


class Client:
    def __init__(self, key):
        self.key=key
        self.kid=None
        self.nonce=None
        pub=key.public_key().public_numbers()
        self.jwk={'kty':'EC','crv':'P-256','x':b64(pub.x.to_bytes(32,'big')),'y':b64(pub.y.to_bytes(32,'big'))}
        self.http=requests.Session()
        self.http.trust_env=False
        self.http.headers.update({'User-Agent':'Qiyu-SA-single-domain/0.3.46'})
        self.directory=self.request('GET',CA+'/directory').json()
        for field in ('newNonce','newAccount','newOrder'):
            endpoint(self.directory[field])
        tos=self.directory['meta']['termsOfService']
        check(tos.startswith('https://letsencrypt.org/') and '\n' not in tos,'AGREEMENT')

    def request(self,method,url,data=None):
        headers={'Content-Type':'application/jose+json'} if data is not None else {}
        r=self.http.request(method,endpoint(url),data=data,timeout=(8,18),headers=headers,
                            allow_redirects=False,verify=True)
        self.nonce=r.headers.get('Replay-Nonce')
        check(len(r.content)<131072,'BODY')
        if r.status_code not in (200,201,204):
            code=r.json().get('type','').rsplit(':',1)[-1] if r.headers.get('Content-Type','').startswith('application/problem+json') else ''
            raise Refuse('CA_HTTP_'+str(r.status_code)+'_'+(code if re.fullmatch('[a-zA-Z]+',code) else 'ERROR'))
        return r

    def post(self,url,body=None):
        if not self.nonce:
            self.request('HEAD',self.directory['newNonce'])
        check(self.nonce and re.fullmatch('[A-Za-z0-9_-]{8,512}',self.nonce),'NONCE')
        hdr={'alg':'ES256','url':endpoint(url),'nonce':self.nonce}
        self.nonce=None
        if self.kid:
            hdr['kid']=endpoint(self.kid)
        else:
            check(url==self.directory['newAccount'],'ACCOUNT')
            hdr['jwk']=self.jwk
        protected=b64(canonical(hdr))
        payload='' if body is None else b64(canonical(body))
        r,s=decode_dss_signature(self.key.sign((protected+'.'+payload).encode('ascii'),ec.ECDSA(hashes.SHA256())))
        signature=b64(r.to_bytes(32,'big')+s.to_bytes(32,'big'))
        return self.request('POST',url,canonical({'protected':protected,'payload':payload,'signature':signature}))

    def txt(self,token):
        check(re.fullmatch('[A-Za-z0-9_-]{22,256}',token),'TOKEN')
        thumb=b64(hashlib.sha256(canonical(self.jwk)).digest())
        return b64(hashlib.sha256((token+'.'+thumb).encode('ascii')).digest())


def dns(order):
    check(order['identifiers']==[IDENTITY] and len(order['authorizations'])==1,'SCOPE')
    check(order['status'] in ('pending','ready','processing','valid'),'ORDER_FAILED')
    return endpoint(order['authorizations'][0])


def select_challenge(auth):
    check(auth['identifier']==IDENTITY and not auth.get('wildcard') and auth['status'] in ('pending','valid'),'AUTH_SCOPE')
    found=[c for c in auth['challenges'] if c['type']=='dns-01']
    check(len(found)==1 and found[0]['status'] in ('pending','processing','valid'),'DNS')
    endpoint(found[0]['url'])
    return found[0]


def fullchain(pem,leaf_key):
    check(0<len(pem)<=32768 and b'PRIVATE KEY' not in pem,'CHAIN')
    certificates=x509.load_pem_x509_certificates(pem)
    check(2<=len(certificates)<=5,'CHAIN')
    leaf=certificates[0]
    san=leaf.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    check(list(san)==[x509.DNSName(HOST)] and not leaf.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
          and leaf.public_key().public_numbers()==leaf_key.public_key().public_numbers(),'LEAF')
    normalized=b''.join(c.public_bytes(PEM) for c in certificates)
    check(b''.join(pem.split())==b''.join(normalized.split()),'CHAIN_FORMAT')
    if not os.path.lexists(ROOT/'issued.pem'):
        save('issued.pem',normalized)
    check(private('issued.pem')==normalized,'CHAIN_CHANGED')
    if not os.path.lexists(ROOT/'issuers.pem'):
        save('issuers.pem',b''.join(c.public_bytes(PEM) for c in certificates[1:]))
    check(private('issuers.pem')==b''.join(c.public_bytes(PEM) for c in certificates[1:]),'ISSUERS')
    result=subprocess.run(['/usr/bin/openssl','verify','-purpose','sslserver','-verify_hostname',HOST,
                           '-CAfile','/etc/ssl/certs/ca-certificates.crt','-no-CApath','-no-CAstore',
                           '-untrusted',str(ROOT/'issuers.pem'),str(ROOT/'issued.pem')],
                          env={'LC_ALL':'C'},capture_output=True,timeout=10)
    check(result.returncode==0,'TRUST')
    if not os.path.lexists(ROOT/'chain.pem'):
        save('chain.pem',normalized)
    check(private('chain.pem')==normalized,'CHAIN_CHANGED')
    until=getattr(leaf,'not_valid_after_utc',None) or leaf.not_valid_after.replace(tzinfo=dt.timezone.utc)
    print('LE_CERTIFICATE_TRUSTED',HOST,'until',until.isoformat(),flush=True)


def run(mode):
    import fcntl
    first=mode=='--order'
    if first and not os.path.lexists(ROOT):
        ROOT.mkdir(mode=0o700)
    s=ROOT.lstat()
    check(ROOT.resolve()==ROOT and stat.S_ISDIR(s.st_mode) and stat.S_IMODE(s.st_mode)==0o700
          and s.st_uid==s.st_gid==0,'DIRECTORY')
    lock=os.open(ROOT,os.O_DIRECTORY|os.O_NOFOLLOW|os.O_RDONLY)
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    exists=lambda name: os.path.lexists(ROOT/name)
    if exists('chain.pem'):
        fullchain(private('chain.pem'),secret('site.key',False))
        return
    key=secret('account.key',first and not exists('account.url') and not exists('order.started'))
    leaf=secret('site.key',first and not exists('order.started'))
    check(leaf.public_key().public_numbers()!=key.public_key().public_numbers(),'INDEPENDENCE')
    c=Client(key)
    if not exists('account.url'):
        check(first and not exists('order.started'),'ACCOUNT_MISSING')
        tos=c.directory['meta']['termsOfService'].encode('ascii')
        if not exists('agreement.url'):
            save('agreement.url',tos)
        check(tos==private('agreement.url'),'AGREEMENT_CHANGED')
        reg=c.post(c.directory['newAccount'],{'termsOfServiceAgreed':True})
        check(reg.json().get('status')=='valid','ACCOUNT')
        save('account.url',endpoint(reg.headers['Location']).encode('ascii'))
    c.kid=endpoint(private('account.url').decode('ascii'))
    print('LE_ACCOUNT_BOUND',flush=True)
    if not exists('order.url'):
        check(first and not exists('order.started'),'RECONCILE_ORDER')
        save('order.started',HOST.encode('ascii'))
        response=c.post(c.directory['newOrder'],{'identifiers':[IDENTITY]})
        save('order.url',endpoint(response.headers['Location']).encode('ascii'))
    url=endpoint(private('order.url').decode('ascii'))
    order=c.post(url).json()
    auth_url=dns(order)
    print('LE_ORDER',order['status'],order.get('expires','')[:25],flush=True)
    if order['status']=='pending':
        auth=c.post(auth_url).json()
        if auth['status']!='valid':
            choice=select_challenge(auth)
            value=c.txt(choice['token'])
            if not exists('dns.txt'):
                save('dns.txt',value.encode('ascii'))
            check(value.encode('ascii')==private('dns.txt'),'DNS_CHANGED')
            if mode!='--finish':
                print('DNS_RECORD',value,flush=True)
                return
            check(sys.stdin.readline().strip()==value,'DNS_PUBLICATION')
            if choice['status']=='pending' and not exists('challenge.started'):
                save('challenge.started',b'dns-01')
                result=c.post(choice['url'],{}).json()
                check(result['type']=='dns-01' and result['status'] in ('pending','processing','valid'),'CHALLENGE')
            print('LE_CHALLENGE_PENDING',flush=True)
    if mode!='--finish' and order['status']!='valid':
        return
    for _ in range(14):
        order=c.post(url).json()
        check(dns(order)==auth_url,'ORDER_DRIFT')
        if order['status']=='valid':
            fullchain(c.post(endpoint(order['certificate'])).content,leaf)
            return
        if order['status']=='ready' and not exists('finalize.started'):
            csr=(x509.CertificateSigningRequestBuilder()
                 .subject_name(x509.Name([x509.NameAttribute(x509.oid.NameOID.COMMON_NAME,HOST)]))
                 .add_extension(x509.SubjectAlternativeName([x509.DNSName(HOST)]),critical=False)
                 .sign(leaf,hashes.SHA256()))
            save('finalize.started',csr.public_bytes(PEM))
            c.post(endpoint(order['finalize']),{'csr':b64(csr.public_bytes(ser.Encoding.DER))})
        time.sleep(4)
    raise Refuse('POLL_PENDING')


if __name__=='__main__':
    try:
        os.umask(0o077)
        check(sys.platform=='linux' and os.getuid()==os.geteuid()==0 and os.getgid()==0 and sys.flags.isolated
              and sys.dont_write_bytecode and len(sys.argv)==2 and sys.argv[1] in ('--order','--status','--finish'),'CLI')
        run(sys.argv[1])
    except Exception as exc:
        print('ACME_HOLD',str(exc) if isinstance(exc,Refuse) else type(exc).__name__,flush=True)
        sys.exit(2)
