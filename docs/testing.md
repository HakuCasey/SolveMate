# SolveMate 网页端到端测试

用 Playwright 驱动真实浏览器（Chromium），模拟真实用户操作，覆盖主要用户路径。发现的问题一律定位根因后根治，修复配最小回归测试。

## 运行环境

1. 在仓库根目录执行 `npm ci` 和 `npx playwright install chromium`。
2. 使用 `npm start -- --isolated --port 4174` 启动隔离实例。对话提交和续聊用例需要配置可用的测试连接，可向本机服务注入 `apps/local/tests/test_service.py` 中的模拟 Harness。
3. 指定隔离实例的地址运行 Playwright。macOS 等 POSIX 系统执行 `SOLVEMATE_E2E_BASE_URL=http://127.0.0.1:4174 npx playwright test`。Windows PowerShell 先执行 `$env:SOLVEMATE_E2E_BASE_URL = "http://127.0.0.1:4174"`，再执行 `npx playwright test`。测试串行执行，失败时保存 trace 和截图。

## 测试用例清单

状态标记：✅ 通过 · ❌ 失败（已修复）· ⏭️ 跳过（注明原因）。

### A. 启动与数据
- A1 打开应用正常加载，学科/对话/笔记入口可见
- A2 刷新后未发送的草稿与阅读现场保留
- A3 社区服务不可达时，已下载资料仍可阅读（离线）

### B. 学科与资料列表
- B1 学科切换（高等数学 / C 语言）
- B2 「学习资料 / 题目」切换、打开与返回列表
- B3 上传 PDF（处理中状态、失败重试）
- B4 资料改名 / 移动学科 / 删除
- B5 未分类资料归属

### C. 资料阅读（PDF）
- C1 翻页、页码跳转、缩放、单页/连续、分栏
- C2 文字选段 → 加入提问引用 / 记笔记
- C3 离开后返回，阅读位置恢复

### D. 对话与 AI（DSH）
- D1 新建对话、发送问题、追问、停止生成
- D2 机器人切换（全科/高数/C 语言教师）
- D3 会话重命名 / 标签 / 归档 / 恢复 / 删除
- D4 指定页码提问
- D5 关联当前页提问、选段提问
- D6 切换服务/模型、切回恢复原生会话
- D7 失败重试、AI 未配置时的提示
- D8 刷新/服务重启后续聊（会话恢复）
- D9 空输入按 ↑ 回填上一次发送内容

### E. 笔记
- E1 笔记本新建/重命名/删除
- E2 笔记新建/编辑/删除、标签
- E3 从资料/对话建笔记、返回来源
- E4 笔记 PDF 导出
- E5 合并笔记

### F. 机器人配置
- F1 新建/复制/删除/设默认、名称与指令编辑
- F2 配置导入/导出 JSON

### G. 设置
- G1 字号、白天/夜间、四种主题色调
- G2 AI 配置：连接检测、模型选择
- G3 在“备份文件”中导出 ZIP、恢复
- G4 在“用户数据”中查看或更改路径，在“操作记录”中检查并导出诊断日志

### H. 社区内容
- H1 检查更新、下载/更新资料与工具
- H2 下载后离线阅读

### I. 教研工具
- I1 进入教研室、选资料、选工具（讲义/试题研发/试题精讲）
- I2 Skill 与输出模板确认
- I3 教研对话

### J. 学习统计
- J1 学习时长、热图、勋章展示

### K. 应用更新 / PWA
- K1 应用更新状态、离线重开

## 测试结果与修复记录

### 2026-11-30 提交前验证

- 37 项浏览器回归在独立用户目录通过。对话发送、回复与续聊使用模拟 Harness。
- JavaScript 和 TypeScript 测试通过 548 项。Python 测试通过 470 项，另有 2 项按环境条件跳过。类型、格式、共享数据模型和许可证检查通过。
- Web 生产构建验证 PDF 跨页选段、保存笔记、从笔记和对话跳回原文，以及离线重开后翻页。
- 用 v0.0.1 和 v0.0.2 的本机服务生成旧记录，验证新服务升级后保留对话、原生会话编号、草稿和笔记。核对升级前备份、重复升级和旧版写入保护。macOS 打包后使用包内服务再次确认 v0.0.2 数据升级与内置 PDF 阅读。


### 浏览器回归覆盖

- A1 应用加载、侧边栏功能菜单、导航切换（`e2e/smoke.spec.ts`）
- 各主页面（学科/对话/笔记/教研室/机器人）导航、侧栏折叠和标题对齐、账号菜单、宠物改名与重新加载（`e2e/navigation.spec.ts`）
- B1 学科切换（高等数学 / C 语言）、B2 学习资料/题目切换、C1 打开 PDF 阅读（`e2e/subjects.spec.ts`）
- C3 阅读位置在重新打开后恢复，学科与教研室的 PDF 查找可从阅读栏右上角打开（`e2e/reading-position.spec.ts`）
- D1 新建对话、发送、收到回复、追问（`e2e/conversation.spec.ts`）
- D4 指定页码提问正常提交并收到回复（`e2e/reading-context.spec.ts`）
- D5 关联当前页提问正常提交并收到回复（`e2e/current-page.spec.ts`）
- D9 空输入按 ↑ 回填上一次发送内容（`e2e/conversation.spec.ts`）
- D3 左键切换对话，右键管理指定页签；在归档提示处移回进行中（`e2e/conversation-manage.spec.ts`）
- D2 选择机器人后打开 AI 配置，单独修改机器人默认模型时保留当前对话和机器人（`e2e/robot-switch.spec.ts`）
- E 笔记页渲染、F 机器人页展示预置机器人、G1 显示设置（夜间模式）和聊天栏对话字号（`e2e/notes-robots-settings.spec.ts`）
- H 社区内容展示内置资料、I 教研室展示资料与教研工具（`e2e/research-community.spec.ts`）
- G3/G4 备份与恢复双栏分类、导出窗口、数据路径和操作记录入口（`e2e/backup.spec.ts`）

### 补充验证与环境限制

- C2 文字选段提问：浏览器验收覆盖内置 PDF 的实际跨页拖选、保存笔记及来源跳转，验证记录见 [007 设计](features/007-personal-materials/design.md#embedpdf-网页验收)。
- D6–D8 的服务切换、恢复和编号冲突由本机服务测试在独立数据库与模拟 Harness 中验证（`apps/local/tests/test_session_context.py`、`test_session_recovery.py`）。其中同一资料双页签用例核对两个原生会话编号、停止其中一轮后的另一轮结果，以及服务重启后的追问去向。真实 Harness 的跨服务切换仍需单独验收。
- K PWA 离线重开用包含 Service Worker 的生产构建单独验证。安装包下载、进度和取消由桌面自动测试覆盖，系统安装和打开安装包需在实际设备上验收。

### 已修复问题（根因）

- 初始加载竞态：`saveChanges` 在数据未就绪时先等待加载，不再报「原记录尚未读取成功」。
- 生成流程终态：`run_turn` 的 `finally` 补齐 `running → interrupted`，杜绝持久化出 `running + finished` 非法组合。
- 指定页码提问被误拒：前端 `recordQuestion` 对齐后端，`pageNumbers` 非空时不再误判「关联内容尚未读取」。
- KaTeX override 导致许可证检查失败：`generate-license-notices` 容忍 npm ls 的 invalid 非零退出。
