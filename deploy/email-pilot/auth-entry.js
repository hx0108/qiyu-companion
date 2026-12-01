'use strict';
const url=new URL(process.env.QIYU_EMAIL_DATABASE_URL);
url.pathname='/qiyu_email_pilot_20261127';
process.env.QIYU_EMAIL_DATABASE_URL=url.href;
process.env.NODE_ENV='production';
require('node:child_process').execFileSync(process.execPath,['src/production/email-auth-server.js'],{stdio:'inherit',env:process.env});
