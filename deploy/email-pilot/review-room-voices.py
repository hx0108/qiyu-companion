"""Private workstation prompt for the project reviewer; SSH carries the response on stdin."""
import base64
import getpass
import hashlib
import json
import shlex
import subprocess
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
FILES = [
    "deploy/email-pilot/room-voice-review.json",
    "apps/api/scripts/review-email-room-presets.js",
    "apps/api/src/persistence/postgres-voice-preset-review.js",
]
SSH = ["ssh", "-T", "-o", "StrictHostKeyChecking=yes", "-o", "BatchMode=yes",
       "-o", "ConnectTimeout=10", "ai-repair"]
IMAGE = "sha256:8634d2de67a2f6b47309553412d5e82359e2799bcee6c55c04d021262652c4df"


def remote(command, data=b""):
    result = subprocess.run(SSH + [command], input=data, capture_output=True, timeout=60)
    if result.returncode:
        # Only fixed operator error codes from the verifier may be shown.
        detail = result.stderr.decode(errors="replace").strip().splitlines()
        if sys.argv[1:] == ["--prepare"]:
            raise RuntimeError(" ".join(detail)[-1000:])
        code = detail[-1] if detail else ""
        raise RuntimeError(code if code.replace("_", "").isupper() and len(code)<80 else "SSH_OR_CONTAINER_FAILED")
    return result.stdout


def main():
    private = "--private" in sys.argv[1:]
    if private:
        sys.argv.remove("--private")
    inputs = FILES.copy()
    if private:
        inputs[0] = "deploy/email-pilot/private-voice-review.json"
    sources = [(ROOT / name).read_bytes() for name in inputs]
    manifest = json.loads(sources[0])
    fingerprint = hashlib.sha256(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    sums = [hashlib.sha256(source).hexdigest() for source in sources]
    release = hashlib.sha256("".join(sums).encode()).hexdigest()
    directory = "/var/lib/qiyu-email-ops/room-voices/" + release
    if sys.argv[1:] == ["--prepare"]:
        # A new content-addressed directory only. Verify existing copies on a retry.
        script = """
import base64, hashlib, json, os, pathlib, sys
directory=pathlib.Path(sys.argv[1])
directory.mkdir(mode=0o700,parents=True,exist_ok=True)
for i,(blob,expected) in enumerate(zip(json.load(sys.stdin),sys.argv[2:],strict=True)):
    data=base64.b64decode(blob,validate=True)
    if hashlib.sha256(data).hexdigest()!=expected: raise ValueError('digest mismatch')
    dest=directory/str(i)
    if dest.exists():
        if dest.read_bytes()!=data: raise ValueError('existing release differs')
    else:
        import tempfile
        with tempfile.NamedTemporaryFile(dir=directory,delete=False) as tmp:
            tmp.write(data)
        os.chmod(tmp.name,0o444)
        os.replace(tmp.name,dest)
"""
        remote("sudo -n python3 -c "+shlex.quote(script)+" "+directory+" "+" ".join(sums),
               json.dumps([base64.b64encode(source).decode() for source in sources]).encode())
    elif len(sys.argv) != 1 or not sys.stdin.isatty() or not sys.stdout.isatty():
        raise SystemExit("请用本机独立终端打开审核。")
    mounts = " ".join("--mount type=bind,src="+directory+"/"+str(i)+",dst=/app/"+path+",readonly"
                      for i,path in enumerate(FILES))
    runner = ("set -eu; id=$(docker inspect -f '{{.Id}}' qiyu-email-db); "
               'rootfs=/var/lib/docker/rootfs/overlayfs/$id; mountpoint -q "$rootfs"; '
               'test -S "$rootfs/run/postgresql/.s.PGSQL.5432"; '
               'docker run --rm -i --pull=never --network none '
               '--read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 32 --memory 128m '
               '--user 65534:65534 --mount "type=bind,src=$rootfs/run/postgresql,dst=/var/run/postgresql,readonly" '
               +mounts+" "+IMAGE+" node /app/"+FILES[1]+' "$@"')
    command = "sudo -n bash -c "+shlex.quote(runner)+" room-voice-review"
    check = json.loads(remote(command+" --check"))
    if check["fingerprint"] != fingerprint or not check["reviewer_ready"] or check["db"]!="qiyu_email_pilot_20261127":
        raise SystemExit("目标库、审核员或审阅稿校验失败。")
    if sys.argv[1:] == ["--prepare"]:
        print("审核入口已就绪。该审阅稿已批准音色数", check["approved"], "指纹", fingerprint)
        return
    print("栖语 · 私聊消息朗读音色审核\n" if private else "栖语 · 多人房间预置音色审核\n")
    print("、".join(v["name"]+"（"+v["voice_id"]+"）" for v in manifest["voices"]))
    for key in ["scope","catalog","terms","terms_reference","account_evidence","billing_scope"]:
        print(manifest[key])
    print("审阅稿指纹", fingerprint)
    choice = input("输入「批准」或「拒绝」以记录决定，直接回车退出：").strip()
    if choice not in {"批准","拒绝"}:
        return
    submission = {"decision":{"批准":"APPROVED","拒绝":"REJECTED"}[choice],"fingerprint":fingerprint,
                  "password":getpass.getpass("审核员密码（隐藏）："),"code":getpass.getpass("验证器当前六位码（隐藏）：")}
    receipt = json.loads(remote(command, json.dumps(submission,ensure_ascii=False).encode()))
    for item in receipt:
        print(item["voice_id"], item["state"], item["evidence_id"])


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, subprocess.TimeoutExpired) as error:
        raise SystemExit("未取得审核回执。"+str(error) if isinstance(error,RuntimeError) else "连接超时，请核对审核回执。")
