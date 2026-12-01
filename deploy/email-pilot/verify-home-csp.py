"""Check the published public shell at both URLs, without a user session."""
import base64
import hashlib
import sys
from html.parser import HTMLParser
from urllib.request import Request, urlopen


class InlineBlocks(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.blocks = []
        self.active = None

    def handle_starttag(self, tag, attrs):
        if tag in ("style", "script") and "src" not in dict(attrs):
            self.active = []
            self.blocks.append((tag, self.active))

    def handle_data(self, data):
        if self.active is not None:
            self.active.append(data)

    def handle_endtag(self, tag):
        if tag in ("style", "script"):
            self.active = None


def verify(url, headers):
    with urlopen(Request(url, headers=headers), timeout=15) as response:
        if response.geturl() != url or response.headers.get("X-Qiyu-Public-Shell") != "1":
            raise ValueError(f"{url} did not serve the public app shell")
        policies = response.headers.get_all("Content-Security-Policy") or []
        html = response.read().decode("utf-8").replace("\r\n", "\n").replace("\r", "\n")
    parser = InlineBlocks()
    parser.feed(html)
    if not policies or not any(tag == "style" for tag, _ in parser.blocks):
        raise ValueError(f"{url} missing the shell policy or embedded stylesheet")
    for policy in policies:
        directives = dict((parts[0], parts[1:]) for d in policy.split(";") if (parts := d.split()))
        for tag, content in parser.blocks:
            src = "".join(content).encode("utf-8")
            digest = base64.b64encode(hashlib.sha256(src).digest()).decode("ascii")
            allowed = directives.get(tag + "-src-elem", directives.get(tag + "-src", directives.get("default-src", [])))
            if f"'sha256-{digest}'" not in allowed:
                raise ValueError(f"{url} {tag} hash missing from CSP")
    print(url, "verified", len(parser.blocks), "inline blocks")


if __name__ == "__main__":
    origin = sys.argv[1].rstrip("/")
    verify(origin + "/api/email-pilot/app/", {})
    verify(origin + "/", {"Cookie": "qiyu_returning=1"})
