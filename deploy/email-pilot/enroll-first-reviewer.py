"""Run interactively on the deployment operator's Windows workstation."""
import base64
import getpass
import json
import re
import secrets
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PSQL = ["ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
        "ai-repair", "sudo -n docker exec -i qiyu-email-db psql -XqAt -v ON_ERROR_STOP=1 "
        "-U postgres -d qiyu_email_pilot_20261127"]
VERIFY = """
const { verifyTotp, hashPassword } = require('./apps/api/src/domain/reviewer-identity');
const {secret,code,password} = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
if (!verifyTotp(secret, code)) process.exit(2);
process.stdout.write(hashPassword(password));
"""


def enrollment_sql(password_hash, secret):
    if not re.fullmatch(r'scrypt\$16384\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+', password_hash):
        raise ValueError("密码摘要格式无效")
    if not re.fullmatch(r'[A-Z2-7]{32}', secret):
        raise ValueError("验证器密钥格式无效")
    return f"""BEGIN;
LOCK TABLE public.reviewer_accounts IN SHARE ROW EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.reviewer_accounts) THEN RAISE EXCEPTION 'REVIEWER_ALREADY_EXISTS'; END IF;
END $$;
CREATE TEMP TABLE enrollment(password_hash text, mfa_secret text) ON COMMIT DROP;
COPY pg_temp.enrollment FROM STDIN;
{password_hash}\t{secret}
\\.
WITH created AS (
  INSERT INTO public.reviewer_accounts(username,display_name,roles,password_hash,mfa_secret,mfa_required)
  SELECT 'qiyu-voice-reviewer','项目运营审核员',ARRAY['REVIEWER'],password_hash,mfa_secret,true
  FROM pg_temp.enrollment RETURNING reviewer_id
)
INSERT INTO public.ops_audit_events(actor_type,action,resource_type,resource_id,reason)
SELECT 'SYSTEM','REVIEWER_ENROLLED','REVIEWER_ACCOUNT',reviewer_id::text,'首次设置密码并验证 TOTP' FROM created;
COMMIT;
"""


def main():
    if not sys.stdin.isatty() or not sys.stdout.isatty():
        raise SystemExit("请在本机交互终端运行。")
    preflight = subprocess.run(PSQL, input=b"SELECT count(*) FROM public.reviewer_accounts;",
                               capture_output=True, timeout=25)
    if preflight.returncode or preflight.stdout.strip() != b'0':
        raise SystemExit("无法确认空的生产审核员名册。未创建账号。")
    print("栖语 · 项目运营审核员开户\n账号 qiyu-voice-reviewer")
    while True:
        password = getpass.getpass("设置至少 12 位的密码（输入时隐藏）：")
        if len(password) >= 12 and secrets.compare_digest(
                password.encode(), getpass.getpass("再次输入密码：").encode()):
            break
        print("请确保两次密码相同且至少 12 位。")
    secret = base64.b32encode(secrets.token_bytes(20)).decode()
    print("在你的验证器中新建栖语账号，选择基于时间的 6 位验证码。手动设置密钥：", secret)
    while True:
        payload = json.dumps(dict(password=password, secret=secret, code=getpass.getpass("输入验证器当前 6 位码：")))
        result = subprocess.run(["node", "-e", VERIFY], cwd=ROOT, input=payload.encode(), capture_output=True)
        if result.returncode == 2:
            print("验证码未匹配。请检查密钥和设备时间，然后重试。")
            continue
        if result.returncode:
            raise SystemExit("本机校验未完成。未创建账号。")
        break
    # Stream COPY data through SSH stdin. Credentials never enter command arguments.
    response = subprocess.run(PSQL, input=enrollment_sql(result.stdout.decode(), secret).encode(),
                              capture_output=True, timeout=30)
    if response.returncode:
        raise SystemExit("未收到开户成功回执。请让栖语运维核对账号状态。")
    print("审核员账号已创建并绑定验证器。")


if __name__ == "__main__":
    main()
