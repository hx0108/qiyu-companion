"""Build only the domestic, non-interactive preview. No service credentials."""
import hashlib
from pathlib import Path
import re
import subprocess
import tempfile
import cv2

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUT = ROOT / 'output/cn-join'
URL = 'https://qiyu.qualisense.top/join/'


def encode_webp(path, width):
    # Encode the existing approved image at delivery size, without cropping its content.
    return subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(path),
        '-vf', f'scale={width}:-2:flags=lanczos', '-frames:v', '1', '-c:v', 'libwebp',
        '-quality', '86', '-f', 'webp', 'pipe:1'], check=True, stdout=subprocess.PIPE).stdout


def qr_png():
    code = cv2.QRCodeEncoder_create().encode(URL)
    code = cv2.copyMakeBorder(code, 4, 4, 4, 4, cv2.BORDER_CONSTANT, value=255)
    qr = cv2.resize(code, None, fx=24, fy=24, interpolation=cv2.INTER_NEAREST)
    if cv2.QRCodeDetector().detectAndDecode(qr)[0] != URL:
        raise ValueError('QR verification failed')
    ok, data = cv2.imencode('.png', qr, [cv2.IMWRITE_PNG_COMPRESSION, 9])
    if not ok:
        raise ValueError('QR encoding failed')
    return data.tobytes()


def build():
    qr = qr_png()
    assets = {
        'mint.webp': encode_webp(ROOT / 'apps/harmonyos/AppScope/resources/base/media/qiyu_mint.png', 160),
        'sun.webp': (ROOT / 'deploy/email-pilot/welcome.webp').read_bytes(),
        'chat.webp': (HERE / 'scenes/chat.webp').read_bytes(),
        'stage.webp': (HERE / 'scenes/stage.webp').read_bytes(),
        'qr.png': qr,
        'style.css': (HERE / 'style.css').read_bytes(),
        'join.js': (HERE / 'join.js').read_bytes(),
    }
    page = (HERE / 'index.html').read_text(encoding='utf-8')
    OUT.mkdir(exist_ok=True, parents=True)
    if OUT.resolve() != OUT:
        raise ValueError('Unexpected output root')
    stage = Path(tempfile.mkdtemp(prefix='preview-', dir=OUT))
    for name, data in assets.items():
        label, suffix = name.split('.')
        target = label + '-' + hashlib.sha256(data).hexdigest()[:12] + '.' + suffix
        (stage / target).write_bytes(data)
        page = page.replace('{{' + label + '}}', target)
        print(target, len(data))
    if '{{' in page or page.count(URL) != 2 or re.search(r'/api/|<form|<input', page):
        raise ValueError('Expected a self-contained preview')
    (stage / 'index.html').write_bytes(page.encode('utf-8'))
    dest = OUT / 'dist'
    if dest.exists():
        if dest.resolve() != dest or not dest.is_dir():
            raise ValueError('Unexpected dist path')
        dest.rename(OUT / stage.name.replace('preview-', 'previous-'))
    stage.rename(dest)
    print('Verified QR:', URL)


if __name__ == '__main__':
    build()
