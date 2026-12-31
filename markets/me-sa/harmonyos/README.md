# Samarna · HarmonyOS

独立体验工程使用[沙特站入口](Site.ts)，保留阿语、英语与重新验证流程。[工程生成脚本](prepare.mjs)复用[国内基础工程](../../../apps/harmonyos/)的构建模板，替换应用标识、图标和页面。站内沿用文字品牌，系统桌面使用[石墨黑图标](../brand/app-icon.png)。

在沙特站工程安装依赖后，从仓库根目录运行 `node --experimental-strip-types --test markets/me-sa/harmonyos/*.test.mjs`。包含本机 Chrome 检查，不需要连接手机。签名文件、手机记录和已安装应用数据均不在仓库中。

[阿语界面](../../../docs/screenshots/README.md#sa-ar) · [English](../../../docs/screenshots/README.md#sa-en)
