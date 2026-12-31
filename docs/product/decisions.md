# 同一个角色，哪些事可以留到明天？

[项目首页](../../README.md) · [个人决策与失败复盘](retrospective.md) · [产品文档中心](README.md) · [完整图集](../screenshots/README.md)

用户在试聊时说“我喜欢咖啡”，在日常聊天中约好周六看落日，又在《雨夜书店》拿到一张明天出发的车票。第二天，角色能不能问“你赶上车了吗”？

我把保存和使用分成两个决定。先看这句话属于试聊、私聊还是剧情，再看用户允许角色怎样使用它。车票只属于故事。即使用户开启了自动记忆，剧场里的行程也不能变成现实提醒。

| 日常聊天 | 用户管理的回忆 | 独立的剧情存档 |
| :---: | :---: | :---: |
| <a href="../screenshots/cn/chat.png"><img src="../screenshots/cn/chat.png" width="224" alt="知秋和用户聊起河边的银杏"></a> | <a href="../screenshots/cn/memory.png"><img src="../screenshots/cn/memory.png" width="224" alt="回忆时间线中有周六看落日的约定"></a> | <a href="../screenshots/cn/preview.png"><img src="../screenshots/cn/preview.png" width="224" alt="剧场预览说明独立保存和演绎方式"></a> |

上面的场景用来说明规则。截图采用合成账号，三个画面分别展示不同功能。

## 试聊要不要算作第一次正式聊天

用户试一个角色时，可能故意说一句与自己无关的话，只为听听角色会怎样回应。把这句话直接写入长期记忆，用户就得先纠正一条自己从未打算保存的信息。

栖语允许用户试聊后调整语气，决定正式相处时再选择是否带入上下文。选择重新开始时，新会话不会收到试聊内容。试聊也不自动计为正式消息或记忆。代价是系统需要分别处理草稿、过期、撤权和重复确认。

[创建流程](roles/PRD.md) · [确认与撤销测试](../../apps/api/test/role-creation-http.test.js#L194-L262)

## 主动提起与主动查询

如果用户只想让角色少提醒，删除整条回忆会迫使用户下次从头解释。国内记忆 V4.1 将“可以回答”和“可以主动提起”拆成两个判断。

| 已知条件 | 用户下一步 | 应有行为 |
| --- | --- | --- |
| 已保存“下次继续改简历第一段”，用户禁止主动提起 | 打开新会话，说“我回来了” | 不展示这条接续提示 |
| 仍然禁止主动提起 | 明确说“继续改简历第一段” | 本次请求可以使用相关上下文 |
| 用户重新允许主动提起 | 又一次打开会话 | 不补发早先错过的提示 |

这组测试检查了服务端提供的上下文和提示。要判断回复是否自然、是否打扰用户，还需要独立的对话评测和用户研究。

[记忆需求](memory/栖语记忆系统%20V4.1%20产品需求文档.md) · [使用控制](../../apps/api/src/domain/memory-v41-controls.js) · [对应测试](../../apps/api/test/memory-v41-controls.test.js#L53-L65)

## 停止之后

用户在剧场中发出一句话，等待过程中按下停止。即使界面已经关掉加载动画，生成请求仍可能返回。若系统把迟到的台词写入存档，用户下次继续故事时就会看到自己已经取消的内容。

国内剧场的回归测试先让生成请求停在途中，等服务端接受取消后才放回结果。随后重放原请求，同时核对三件事。

- 命令保持 `CANCELLED`。
- 存档里的台词与发送前一致。
- 生成次数仍为一次。同一请求再次到达时不会重复派发。

这里特意保留了第一次派发。停止能阻止迟到的结果写进故事，已经发出的请求仍可能产生供应商成本。

[国内剧场需求](theatre/国内版_PRD.md) · [回合处理](../../apps/api/src/domain/story-v2/turns.js) · [取消与重放测试](../../apps/api/test/story-v2.test.js#L128-L143)

## 双语剧场

《星图》里，玩家问“翻过这张纸会怎样”，和玩家选择“翻过这张纸”，应该得到不同的处理。沙特站需要在两种语言里保留这个区别，同时让阿语读者能按从右到左的顺序操作。

| 阿语 · 从右向左 | 英语 · 从左向右 | 英语 · 暂停后回顾 |
| :---: | :---: | :---: |
| <a href="../screenshots/sa-ar/play.png"><img src="../screenshots/sa-ar/play.png" width="224" alt="星图第一幕，阿语行动选项及方向箭头"></a> | <a href="../screenshots/sa-en/play.png"><img src="../screenshots/sa-en/play.png" width="224" alt="星图第一幕，英语行动选项及方向箭头"></a> | <a href="../screenshots/sa-en/recap.png"><img src="../screenshots/sa-en/recap.png" width="224" alt="回顾已获得的线索并继续故事"></a> |

界面按阅读方向排版，剧情引擎根据已确认的选择推进。自动化检查遍历两部故事、全部搭档、两种语言和两种模式，共走完 **672 条路径，抵达 5 种结局**。对需要生成的选项，测试先检查未确认时进度是否保持原样，再比对确认后生成路径与静态路径的状态。

测试用固定示例代替模型回复。路径数描述程序覆盖范围，无法据此判断阿语自然度或真实玩家的通关率。

[沙特剧场方案](theatre/中东版_技术实施方案.md) · [剧情引擎](../../markets/me-sa/src/story/engine.mjs) · [路径与问句测试](../../markets/me-sa/test/story-graph.test.mjs#L34-L100)

## 如何衡量长期价值

角色能接上次的话题，是否会让更多用户在一个月后主动回来？只观察完成首聊的人，会把从未开口的用户排除在外。如果两组在第一次互动前就有流失差异，这样比较会改变结论。

国内连续性实验的 D30 指标以**全部随机分组用户**为分母。分子统计首次互动后第 29 至 35 天有核心有效互动的用户。未首聊者保留在分母中。观察期未结束、任一组为空或数据覆盖不完整时，报表保留人数并暂停计算比例。

仓库提供合成数据回放，覆盖重复回复、跨角色记录、观察期边界和缺组等情况。真实效果还需要完整分组记录、达到观察期的样本，以及对用户主动限制记忆原因的研究。

[指标与采集方案](analytics/栖语用户行为与订阅埋点方案.md) · [报表实现](../../apps/api/scripts/run-continuity-d30-report.js) · [回放测试](../../apps/api/test/continuity-d30-report.test.js)

[研究任务和分母示例](../research/README.md) · [模型误判复盘](../ai-evaluation/README.md) · [双语首屏案例](samarna.md) · [收费与服务成本](../business/README.md)

## 复核这些判断

按[本机体验](../../README.md#本机体验)分别为两个站点安装依赖后，在仓库根目录执行。测试使用合成数据。

```powershell
node --test apps/api/test/role-creation-http.test.js apps/api/test/memory-v41-controls.test.js apps/api/test/story-v2.test.js apps/api/test/continuity-d30-report.test.js
node --test markets/me-sa/test/story-graph.test.mjs markets/me-sa/test/story-clock.test.mjs
```

[查看完整验证记录与跳过项](../verification-2026-12-31.md)
