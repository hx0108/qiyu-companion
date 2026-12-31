'use strict';
// Only synthetic identities from isolated database fixtures. Never read process.env.
const saleEnv=(...ids)=>({QIYU_CN_OPERATOR:'本地样本',QIYU_CN_SUPPORT_EMAIL:'support@example.test',
  QIYU_CN_SALE_ACCOUNTS:ids.join(','),QIYU_CN_SALES_PAUSED:'false'});
function fixtureSales(...ids) {
  return require('../../src/domain/cn-month-sales').salesPolicy(saleEnv(...ids));
}
module.exports={saleEnv,fixtureSales};
