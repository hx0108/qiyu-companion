"""Read-only, no cookies or login. Run against the deployed preview, never follow a redirect."""
import json
from pathlib import Path
import statistics
import subprocess
import cv2
import numpy as np

DIST = Path(__file__).resolve().parents[2] / 'output/cn-join/dist'
HOST = 'https://qiyu.qualisense.top'
JOIN = HOST + '/join/'


def get(path, expected):
    reply = subprocess.run(['curl.exe', '-q', '-sS', '--max-time', '15', '--proto', '=https',
                            '-w', '\\n%{http_code} %{time_total} %{redirect_url}', HOST + path],
                           stdout=subprocess.PIPE, check=True).stdout
    body, result = reply.rsplit(b'\n', 1)
    code, timing, dest = result.decode().split(' ', 2)
    if int(code) != expected or (expected == 302 and dest != JOIN):
        raise ValueError(f'Unexpected status or redirect for {path}: {code}')
    return body, round(float(timing) * 1000, 1)


def main():
    get('/join', 302)
    get('/join/unmapped-preview', 404)
    get('/api/email-pilot/', 200)
    get('/api/email-pilot/app/api/v1/home-bootstrap', 401)
    timings = []
    assets = {}
    for _ in range(5):
        raw, ms = get('/join/', 200)
        if raw != (DIST / 'index.html').read_bytes():
            raise ValueError('Public preview does not match the verified local HTML')
        timings.append(ms)
    qr = None
    for file in DIST.iterdir():
        raw, ms = get('/join/' + file.name, 200)
        if file.read_bytes() != raw:
            raise ValueError('Asset mismatch ' + file.name)
        assets[file.name] = len(raw)
        if file.name.startswith('qr-'):
            pixels = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_GRAYSCALE)
            qr = cv2.QRCodeDetector().detectAndDecode(pixels)[0]
    if qr != JOIN:
        raise ValueError('Incorrect public QR')
    print(json.dumps(dict(join=qr, htmlMedianMs=statistics.median(timings), htmlMs=timings,
                          exactFiles=assets, totalBytes=sum(assets.values()), redirect=302,
                          unknown=404, emailWelcome=200, anonymousBootstrap=401)))


if __name__ == '__main__':
    main()
