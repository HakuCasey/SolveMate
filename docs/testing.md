# 测试说明

本页是项目测试入口。测试用例清单、单元测试、端到端脚本与测试样本均随代码维护。

- [功能测试用例清单](testing/test-cases.md)：稳定用例编号、适用端、操作、预期与覆盖脚本。
- [测试样本](../e2e/fixtures/README.md)：可提交样本的用途与生成方式。

## 测试目录结构

| 位置                             | 职责                                                       |
| -------------------------------- | ---------------------------------------------------------- |
| `apps/web/src/**/*.test.ts(x)`   | 前端状态、组件、存储与迁移单元测试（Vitest）               |
| `apps/desktop/tests/*.test.mjs`   | 桌面窗口、进程与更新逻辑单元测试（Node test runner）           |
| `apps/desktop/tests/window-regression.cjs` | macOS 双屏原生回调与窗口行为回归 |
| `apps/local/tests/`              | 本机 AI 服务、SQLite 用户存储与 PDF 处理测试（pytest）     |
| `apps/server/tests/`             | 社区内容服务与发布工具测试（pytest）                       |
| `scripts/tests/*.test.mjs`       | 启动脚本与构建辅助脚本单元测试（Node test runner）         |
| `packages/deepmerge/test/`       | 依赖安全补丁回归测试                                       |
| `e2e/`                           | Web 与桌面安装版共用的 Playwright 端到端测试、辅助与样本   |
| `docs/testing/test-cases.md`     | 按功能模块组织的稳定用例清单                               |

## 运行测试

### 常规静态与单元测试

在仓库根目录执行：

```sh
npm run check           # 测试清单、契约、TypeScript 与 ESLint 校验
npm run format:check    # Prettier 格式检查
npm test                # 前端、桌面、启动脚本与补丁单元测试
```

Python 服务的检查与单元测试见 [本机 AI 服务](../apps/local/README.md#检查) 与 [社区内容服务](../apps/server/README.md#检查)。

内置内容安装与升级的定向回归使用 `apps/local/tests/test_builtin_content.py`，覆盖保留用户目录的升级、用户修改与草稿保留、同 ID 保留原条目、同名不同 ID 独立补入、模板路径、删除后补回、失败重试及 ZIP 恢复；它不代替 Windows 安装程序实机验收。

### Web 端到端测试

准备隔离实例后运行 Playwright：

```sh
npm ci
npx playwright install chromium
npm start -- --isolated --port 4174
```

另一终端执行所需脚本（默认访问 `http://127.0.0.1:4174`）：

```sh
npx playwright test e2e/navigation-layout.spec.ts
```

- 指定其他隔离端口时，通过 `SOLVEMATE_E2E_BASE_URL` 传入完整地址（禁止指向日常使用的 `4173` 实例；写入型用例需同时设置 `SOLVEMATE_E2E_ISOLATED=1`）。
- 并行运行多组 Playwright 进程时，为各进程指定独立的 `--output test-results/<名称>`，避免互相清理产物。

### 桌面安装与更新验收

主分支推送或手动运行 Check 时，Windows 托管运行器从同一份源码构建版本号为 `0.0.0` 的测试包和当前版本安装包。两者只在运行器内使用。安装测试包后写入一条草稿，通过应用的更新接口检查版本、取消下载、重新下载。测试用本机 HTTP 服务提供清单和安装包，指定独立保存路径。校验 SHA-256 后静默运行下载的安装包，核对应用版本、用户数据目录编号和草稿。该测试不验证公网下载、历史版本数据结构或安装向导的手动操作。

Windows 验收分别检查资源管理器打开的目录（`DN-FILE-05`）和实际选中的文件（`DN-FILE-01` 至 `03`）。在新目录中定位文件名含中文和空格、字面 `%20` 或 `#` 的文件，再定位同目录下的另一个文件。每次都必须只选中指定路径的文件。无法确认选中结果时，用例失败。

Windows 在每个可用显示器上验证最大化和还原。单屏运行结果只覆盖单屏。macOS 和 Windows 都使用实际打包应用与 LibreOffice，导入三页 PPTX 并在重开后核对阅读位置。正式安装包的签名、历史版本升级、真实双屏拖动和手动操作仍需实机验收。

### 桌面端到端测试

桌面测试通过 `playwright.desktop.config.ts` 启动实际打包应用（`npm run desktop:package` 产物），并校验 `app.isPackaged`、独立用户数据目录与冻结 Python 服务：

```sh
npm run desktop:package
SOLVEMATE_DESKTOP_TEST_DIR=.debug-instances/desktop-run \
SOLVEMATE_DESKTOP_TEST_CONTENT_URL=http://127.0.0.1:8000/api/v1 \
npm run test:desktop -- --output=test-results/desktop-run
```

共用脚本通过 `e2e/desktop-fixture.ts` 兼容 Web 与桌面双端运行。隔离 Web 实例和桌面首窗均先完成初始数据准备，脚本无需预先手动打开应用；仅依赖 Electron 原生窗口、进程或安装包生命周期的用例集中在 `desktop-native.spec.ts` 中，网页运行时自动跳过。原生全屏用例要求 macOS 已解锁；锁屏时会明确跳过，不能视为已验收全屏。`DN-STUDY-01` 在网页模式下自动启动独立临时服务和空数据目录，不修改当前实例的用户数据。

### macOS 窗口回归

连接两块屏幕并解锁 macOS 后执行：

```sh
npm run test:window --workspace @solvemate/desktop
npm run test:desktop -- e2e/desktop-native.spec.ts -g DN-SYS-05
```

第一条使用独立临时目录，覆盖跨屏移动回调、各屏还原、全屏退出、尺寸变化来源及保存重开；边缘调整的事件作为控制器参数传入，不向系统派发鼠标事件。第二条检查实际安装包中的标题栏、内容区域、窗口还原和策略隔离。具体预期见 [DESK-07～DESK-10](testing/test-cases.md)。原生构建需要 Xcode Command Line Tools；受影响 Electron 版本的反例验证方法见[桌面说明](../apps/desktop/README.md#macos-原生窗口回归)。

真实鼠标的跨屏抓取点、标题栏双击和绿色按钮按清单实机验证；程序移窗或构造事件不能替代这些操作。

`DN-LIFE-07` 在安装包中覆盖首条草稿写入后重启，以及旧容器缺失数据的启动升级和重复启动；数据库事务、失败回滚及原库备份由 `apps/local/tests/test_user_data.py` 同时验证。

桌面共用夹具每次执行为每个用例创建新的独立目录，目录路径包含测试编号摘要，并写入运行身份附件；同一用例内的应用操作仍使用这份目录。旧运行留下的数据库不作为下一次运行的隐式输入，升级、故障恢复和重启场景由对应测试显式准备数据。

生成等待提示的定向回归见 `apps/local/tests/test_generation.py`、`ReplyActivity.test.ts` 和 `ai/state.test.ts`，使用可控时钟和模拟 Harness 验证无进展提示不会停止任务，提示后仍可接收正文、工具信息和文件链接，以及手动停止与真实异常。测试不等待实际 5 分钟，也不调用真实模型。

### 真实 AI 与环境专项

- `real-ai.spec.ts` 中的真实模型调用默认跳过，需显式设置 `SOLVEMATE_E2E_REAL_AI=1` 并通过 `SOLVEMATE_E2E_AI_CONFIG`（桌面为 `SOLVEMATE_DESKTOP_TEST_AI_CONFIG`）传入专用测试连接配置；不调用 Codex 真实模型。
- PDF 中文提取测试需本机 Chrome：

  ```sh
  SOLVEMATE_TEST_PDF_BROWSER=1 apps/server/.venv/bin/python -m pytest apps/local/tests/test_print_font.py -c apps/local/pyproject.toml
  ```

- `test-results/`、`apps/web/.debug-builds/` 与 `.debug-instances/` 为本机运行产物，已加入 `.gitignore`，不提交到仓库。

## 端到端脚本索引（`e2e/`）

端到端用例按业务模块合并为 12 个测试文件：

| 文件                                                                  | 覆盖范围                                                           |
| --------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [navigation-layout.spec.ts](../e2e/navigation-layout.spec.ts)         | 全局导航、侧栏收起展开、分隔线缩放、窄屏布局、主题切换与用户菜单   |
| [subjects-materials.spec.ts](../e2e/subjects-materials.spec.ts)       | 学科增删改排序、PDF/PPTX/多图导入、重复与异常文件校验、删除后保留  |
| [reading.spec.ts](../e2e/reading.spec.ts)                             | PDF 翻页、缩放、全文查找、阅读位置恢复、高亮/下划线/批注与双向引用 |
| [conversations.spec.ts](../e2e/conversations.spec.ts)                 | 会话新建/重命名/归档/排序、页签草稿与横向滚动条、路径链接与普通对话 |
| [conversation-queue.spec.ts](../e2e/conversation-queue.spec.ts)       | 待发送消息队列、附件副本、取回草稿、失败重试与旧版队列迁移         |
| [notes.spec.ts](../e2e/notes.spec.ts)                                 | 笔记本与笔记管理、富文本/公式/图片光标、Markdown/ZIP/PDF 导入导出  |
| [robots.spec.ts](../e2e/robots.spec.ts)                               | 机器人配置增删改排序、JSON 导出、多窗口冲突与默认切换      |
| [skills-research.spec.ts](../e2e/skills-research.spec.ts)             | 技能分组与草稿冲突、当前对话挂载技能、教研室资料与技能选择及恢复   |
| [discovery-community.spec.ts](../e2e/discovery-community.spec.ts)     | 发现分类/搜索/收藏/本地条目、社区资料与技能下载更新及断网重试      |
| [settings-backup-data.spec.ts](../e2e/settings-backup-data.spec.ts)   | 系统设置、ZIP 备份恢复、数据目录切换与删除、诊断日志、学习统计与更新 |
| [desktop-native.spec.ts](../e2e/desktop-native.spec.ts)               | 桌面安装版冷启动、单实例、窗口与浮层布局、异常数据库提示、原生文件打开与安装包更新 |
| [real-ai.spec.ts](../e2e/real-ai.spec.ts)                             | 真实 DSH/Hermes 对话、指定页码提问、停止/排队/续聊与服务切换确认   |

## 维护规范

1. 功能变更时，在同一提交更新用例清单、对应模块测试脚本及必要样本；用例编号不重排、不复用。
2. 下线功能移除可执行用例，并在清单的“编号退役”说明；升级清理测试继续保留。
3. 自动化脚本应自行构造或登记输入，截图与临时文件统一写入 `testInfo.outputPath(...)`，不得依赖开发者日常数据或个人绝对路径。
4. 运行 `npm run test:inventory` 校验用例编号唯一性、脚本索引和样本完整性。
