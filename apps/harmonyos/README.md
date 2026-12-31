# 栖语鸿蒙体验工程

[页面入口](entry/src/main/ets/pages/Index.ets)通过 ArkWeb 加载[国内邮箱站](entry/src/main/ets/data/Site.ts)。登录状态由应用独立保存。当前提交保留基础工程，个人调试包、签名材料和应用市场资料不随仓库分发。

在项目根目录运行 `node --experimental-strip-types --test apps/harmonyos/test/*.test.mjs` 可检查本地交互、素材和入口限制。该命令不编译或签名 HAP。使用 DevEco Studio 构建时需要自行配置匹配的 SDK 和调试签名。

[国内版界面](../../docs/screenshots/README.md#cn) · [沙特站工程](../../markets/me-sa/harmonyos/README.md)
