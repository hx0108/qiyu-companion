"""No network, no real account/key files."""
import hashlib
import base64
import json
import runpy
import unittest
from pathlib import Path
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

a=runpy.run_path(str(Path(__file__).resolve().parents[1]/'release/member-acme.py'))
ca=a['CA']
host=a['HOST']
url=ca+'/acme/chall/abc-12/34'
decode=lambda s:base64.urlsafe_b64decode(s+'='*((-len(s))%4))


class Check(unittest.TestCase):
    def test_no_external_destinations(self):
        self.assertEqual(a['endpoint'](url),url)
        for dest in [ca+'.example.org/acme/test',ca+'@example.org/acme/test',ca+'/acme/../x',ca+'/acme/x?next=other',
                     'http://acme-v02.api.letsencrypt.org/directory']:
            with self.assertRaises(a['Refuse']):
                a['endpoint'](dest)

    def test_dns_only_without_wildcard(self):
        one={'type':'dns-01','url':url,'status':'pending'}
        auth={'identifier':{'type':'dns','value':host},'challenges':[{'type':'tls-alpn-01'},one],'status':'pending'}
        pick=a['select_challenge']
        self.assertIs(pick(auth),one)
        for diff in [dict(wildcard=True),dict(identifier={'type':'dns','value':'qualisense.top'}),
                     dict(challenges=[one,one]),dict(challenges=[{'type':'http-01'}])]:
            with self.assertRaises(a['Refuse']):
                pick({**auth,**diff})
        with self.assertRaises(a['Refuse']):
            a['dns'](dict(identifiers=[auth['identifier']]*2,authorizations=[url],status='ready'))

    def test_post_as_get_empty_and_challenge_explicit(self):
        cls=a['Client']
        c=cls.__new__(cls)
        c.key=ec.generate_private_key(ec.SECP256R1())
        c.kid=ca+'/acme/acct/1'
        c.request=lambda method,target,body:json.loads(body)
        for body,wire in [(None,b''),({},b'{}')]:
            c.nonce='syntheticNonce'
            packet=c.post(url,body)
            self.assertIsNone(c.nonce)
            self.assertEqual(decode(packet['payload']),wire)
            self.assertEqual(json.loads(decode(packet['protected'])),
                             {'alg':'ES256','kid':c.kid,'nonce':'syntheticNonce','url':url})
            raw=decode(packet['signature'])
            signature=encode_dss_signature(int.from_bytes(raw[:32],'big'),int.from_bytes(raw[32:],'big'))
            c.key.public_key().verify(signature,(packet['protected']+'.'+packet['payload']).encode(),ec.ECDSA(hashes.SHA256()))

    def test_dns_value_is_not_the_token(self):
        cls=a['Client']
        c=cls.__new__(cls)
        c.jwk={'y':'fake','x':'demo','kty':'EC','crv':'P-256'}
        token='a'*36
        b64hash=lambda s:base64.urlsafe_b64encode(hashlib.sha256(s).digest()).rstrip(b'=')
        thumb=b64hash(b'{"crv":"P-256","kty":"EC","x":"demo","y":"fake"}')
        self.assertEqual(c.txt(token).encode(),b64hash(token.encode()+b'.'+thumb))
        with self.assertRaises(a['Refuse']):
            c.txt('a bad token')


if __name__=='__main__':
    unittest.main()
