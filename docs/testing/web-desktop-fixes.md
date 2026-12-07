# 桌面发现的七项共用问题：Web 回归

日期：2026-12-07。业务代码基线为 `604af4b`。本轮只新增测试和记录，没有修改产品实现、提交或推送代码。

## 环境与范围

使用 Chromium 打开 `npm start -- --isolated --port 4207` 构建的网页版，连接独立本机服务与用户数据。没有使用 Electron，也没有向 4173 的正式数据写入测试内容。浏览器的 Service Worker 在本组测试中关闭；本轮验证当前页面与本机服务，不扩展为 PWA 离线更新验收。

独立数据保存在 `.debug-instances/4207/user`。DSH/Hermes 真实调用仅使用新建的验收会话，完整原生会话编号与问答在报告附件和独立数据库中保留，没有删除测试对话或用户原会话。

## 结果

| 原缺陷 | 浏览器验证 | 结果 | 证据 |
| --- | --- | --- | --- |
| D-001 学习段位未回退 | 写入九天前八小时的区间，检查八个完整休息日、回退为七小时的段位值、真实时长不减、提醒确认后重开不重复 | 通过 | `web-seven-fixes/report.json`，WB-01 |
| D-003 公式后光标错位 | 键盘跨公式输入、移至行尾、回车、插入引用，再核对 Markdown 分段；不增加按键间等待 | 连续三次通过 | `web-seven-formula/report.json` |
| D-004 停止后的正式状态仍为 running | 真实 DSH 生成中排队两条，停止后核对执行库和正式对话均为 cancelled，再发送指定条目，其他条目保留 | 通过 | `web-seven-stop/report.json`，WB-04 |
| D-005 草稿立即刷新丢失 | 输入后立即刷新，连续三次重开保留；另验输入后立即关闭标签页，新建标签页仍有草稿 | 通过 | `web-seven-fixes/report.json`、`web-seven-draft-close2/report.json`，WB-05 |
| D-006 非法 PDF 页码未恢复 | 输入 0、负数、超范围值和空值后回车恢复到有效页码，正常页码仍能跳转 | 通过 | `web-seven-fixes/report.json`，WB-06 |
| D-009 切换服务后仍用旧配置 | 真实 DSH → Hermes → DSH；在当前页通过本机配置变更服务，发送出现确认，取消保留草稿，确认后使用新配置并带入历史标记 | 通过 | `web-seven-fixes/report.json`，WB-09；附件登记各轮完整原生编号 |
| D-011 清空笔记仍可保存 | 全选并删除实际 SVM 富文本正文，保存禁用；输入新正文后保存成功 | 通过 | `web-seven-fixes/report.json`，WB-11 |

所有报告位于仓库忽略的 `test-results/` 下。七项功能均有 Web 通过证据；不是把桌面或单元测试通过换算为 Web 通过。

## 首轮失败与核对

WB-04 首次在队列出现“发送已暂停”后立即断言 AI 已结束，读到 running。队列暂停与 Harness 完成取消是两个事件；独立读取证明执行库和正式对话随后均为 cancelled。本例改为等待执行库的实际 cancelled 终态，再立即核对正式对话并完成队列发送，未加入固定睡眠，也未修改业务代码。

WB-05 单独重跑时，上一轮保留的草稿使初始“发送按钮禁用”断言不成立。测试现在先清空本例独立输入框，建立空输入前提，再输入新的验收内容；未清空数据库。追加的立即关闭标签页步骤已通过。

## 与 4173 的一致性

4173 返回的主脚本与本地 `apps/web/dist` 一致，SHA-256 为 `aec99ca697c4a1067029012b6f5035d7080b4d858c7385804ada43b7243e8d27`。逐个比较正式与隔离构建的 JavaScript 分块，归一化社区服务端口及由其产生的资源哈希后，所有分块一致。测试没有重新构建或重启正式实例。

## 重跑

使用尚未运行过的新隔离端口和数据目录；学习段位用例需要没有当日学习区间的初始状态。真实 AI 配置文件只留在本机，不提交密钥或账号配置。

```sh
npm start -- --isolated --port 4207

SOLVEMATE_E2E_BASE_URL=http://127.0.0.1:4207 \
SOLVEMATE_E2E_ISOLATED=1 \
SOLVEMATE_E2E_REAL_AI=1 \
SOLVEMATE_E2E_AI_CONFIG=/absolute/path/to/test-dsh-config.json \
PLAYWRIGHT_JSON_OUTPUT_NAME=test-results/web-regression/report.json \
npx playwright test e2e/web-desktop-fixes.spec.ts \
  --output=test-results/web-regression --reporter=list,json

SOLVEMATE_E2E_BASE_URL=http://127.0.0.1:4207 \
npx playwright test e2e/note-editor-format.spec.ts \
  --grep '用方向键跨过公式' --repeat-each=3 \
  --output=test-results/web-formula
```

`web-desktop-fixes.spec.ts` 默认跳过，避免在日常实例中写入人工学习区间。设定独立实例开关后执行四项普通操作，真实 AI 两项还需额外显式启用。相关脚本纳入 TypeScript 与用例目录检查。
