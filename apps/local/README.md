# SolveMate 本机服务

本服务在用户电脑上连接已安装的 DeepSeek Harness、Hermes 或 Codex，负责 Harness 进程、模型选项、会话绑定、执行记录和权限确认，并提供个人记录、上传资料和已下载课程的本机保存与处理。社区内容服务仍位于 `apps/server/`，个人问题和资料不经过社区内容服务。

## 启动

按仓库 README 准备 `apps/server/.venv`，并在其中安装本目录 `requirements.lock` 的额外依赖后，在仓库根目录执行 `npm start`。脚本同时启动网页、社区内容服务和本机 AI 服务，按 `Ctrl+C` 统一停止。本服务使用该 Python 环境中的 FastAPI、Pydantic、Uvicorn、PyYAML 和 websockets，启动时直接加载本目录的源代码。

开发时可在仓库根目录单独启动：

```bash
apps/server/.venv/bin/python -m uvicorn solvemate_local.main:create_app --factory --app-dir apps/local/src --host 127.0.0.1 --port 8765
```

Windows PowerShell 使用：

```powershell
apps\server\.venv\Scripts\python.exe -m uvicorn solvemate_local.main:create_app --factory --app-dir apps/local/src --host 127.0.0.1 --port 8765
```

网页开发服务与构建预览默认将 `/local-api/` 转发到本机端口 8765，使用 `npm start -- --local-port <端口>` 时代理会跟随指定端口。默认健康检查位于 `http://127.0.0.1:8765/healthz`。

## 配置 Harness

先安装要使用的 Harness，并在其中完成账号登录或模型服务配置。

### DeepSeek Harness

先安装 DeepSeek Harness，并在 Harness 中完成账号登录或模型服务配置。桌面窗口不必打开，本服务使用安装包附带的运行时启动独立原生 Host，实时接收正文、工具状态与权限请求。每轮结束后退出对应 Host，下轮恢复同一会话。

在 SolveMate 的“系统设置 → AI 配置”中选择 DeepSeek Harness、检测连接，再选择实际返回的模型和推理强度并保存。正常情况下通过 PATH 查找 `dsh`，页面不显示安装路径；命令缺失时显示路径输入框，填入对应系统的默认安装位置并自动检测一次；默认位置仍找不到程序时再提示用户修改。模型列表不代表每个模型的鉴权和额度均已验证；实际提问失败时会保留问题并显示错误。

- macOS 与 Windows：优先使用 PATH 中的 `dsh` 命令。未注册命令时尝试默认安装位置：macOS 为 `/Applications/DeepSeek Harness.app`；Windows 为系统用户程序目录下的 `DeepSeek Harness`，通常是 `%LOCALAPPDATA%\Programs\DeepSeek Harness`，支持系统目录重定向。默认位置也未找到时，可手动填写实际位置。
- 手动路径支持 macOS 的 `.app` 或包内命令，以及 Windows 的 `DeepSeek Harness.exe`、安装目录或社区 `dsh.cmd`。不扫描整个磁盘，也不修改系统命令注册；第三方 `.cmd`、`.bat` 暂不支持。
- 模型标识按运行时返回值保存，不根据显示名称拼接。
- 连接检测不发起模型推理。真实提问会使用所选模型服务，遵循该服务的用量规则。

### Hermes

通过原生 `hermes acp` 接入回复、工具和会话恢复。连接检测通过安装自身的 SDK 读取模型目录，不创建检测会话；模型编号与 ACP 保持一致。正式提问在创建原生会话时显式指定所选模型，再由 ACP 加载同一编号，避免先初始化 Hermes 的全局默认模型。先运行 `hermes acp --check` 确认 ACP 依赖，再在 SolveMate 检测连接、选择模型并保存；原生 Gateway SDK 或严格加载能力不支持时，按提示更新 Hermes。

优先使用 PATH 中的原生 `hermes` 命令。找不到时，macOS 尝试 `~/.local/bin/hermes`，Windows 尝试 `%LOCALAPPDATA%/hermes/bin/hermes.exe`，对应社区源码安装器的 CLI 位置。其他位置可手动填写；Windows MSIX 安装优先使用系统执行别名。不通过 shell 执行 `.cmd`、`.bat`，也不跨 Windows 与 WSL 查找程序。

配置目录取本机服务继承的 `HERMES_HOME`，未设置时遵循 Hermes 平台默认与 `HERMES_DATA_DIR_SUFFIX`。SolveMate 不导入 Hermes 的 Python 包、不复制密钥、不修改其全局默认模型。退出只关闭 SolveMate 持有的 ACP 客户端，不直接停止用户自己的 Gateway。

### Codex

通过 `codex app-server --listen stdio://` 接入，使用 Codex 现有登录与模型配置。先安装 Codex CLI 并完成登录或模型服务配置，再在 SolveMate 选择 Codex、检测连接、选择模型和推理强度并保存。不要求另行申请 API 密钥，不读取或复制凭据文件。

检测读取账号状态、当前模型配置和分页模型目录，不创建 thread 或请求模型。当前配置的自定义模型未在目录列出时，保留该模型，不推测其他模型或其推理选项。目录不代表每个模型的权限和额度都已验证，真实调用结果以执行状态为准。

优先通过 PATH 查找 `codex`。找不到时显示 CLI 路径，默认候选为 `~/.local/bin/codex`，Windows 为 `~/.local/bin/codex.exe`，实际安装位置可以修改。Windows 的社区 npm 命令若是 `.cmd`，只查找对应 npm 包的原生 `codex.exe`，不通过 shell 执行批处理；仅安装在 WSL 内的程序不能由 Windows 本机服务直接调用。

正式对话使用原生 thread，模型与推理强度按轮传入；恢复保留 thread 编号，停止使用该轮的原生 turn 编号。正文按原生增量显示，并以最终消息校正。权限只提供当前操作或当前轮次的决定，不提供会话级授权。无法完整显示的超长权限内容仅提供拒绝，未支持的客户端请求明确返回错误。

### 多服务与对话绑定

各服务的连接配置分别保存，检测成功后可在机器人和对话中选择。全局默认通过单独操作选择，保存其他连接不改变默认。机器人使用全局默认或独立选择已连接的服务与模型；修改配置不改写历史执行。发送、重试和排队派发前读取最新机器人选择，并检查它与当前原生会话所属服务是否一致。

已有对话切换机器人时建立新对话。切换服务只保存选择与确认，不立即创建原生会话；实际发送时在目标服务重建并带入已有对话。未发送就切回原服务时继续原编号，实际发送后再切回则重新检查和重建。同一服务内切换模型继续原 session；明确找不到原会话时，由用户确认是否重新发起。取消或重建失败保留原消息、绑定和待发送内容，规则见 [006](../../docs/features/006-ai-conversation-metadata/spec.md)。

DSH 与 Hermes 的检测只读取协议与模型目录，不创建或恢复检测会话；历史检测记录保留。模型鉴权、额度和实际回复在正式提问时确认。

## DSH 自定义模型配置

以下桌面配置补丁仅适用于 DSH；Hermes 直接提供自身的模型目录。

本机服务按其继承的 `DSH_HOME` 定位配置，未设置时使用当前用户的 `.dsh`。macOS 和 Windows 使用相同规则；其他进程单独设置的环境变量不会自动传给 SolveMate。

当前复用桌面配置 `profiles/desktop/cordis.patch.yml` 中 `@deepseek-ai/dsh-llm-pi-ai` 的模型提供方设置。ACP 的有效配置通过 DSH 社区 `--dump-config` 获取；保留 ACP 与共享配置中的已有提供方，同名配置以 ACP 的有效值为准。桌面界面插件和其他设置不进入本机 Host。

运行时通过社区 `--patch` 加载提供方配置。临时文件位于系统临时目录、以当前用户权限创建，进程关闭后删除；不写入项目、连接数据库或日志。模型配置中的凭据引用交给 Harness 解析，不读取它的凭据库。更改模型提供方后，重新检测并保存连接，以便加载新配置。临时启动补丁禁用配置编辑器，选择会话模型不会修改 DSH 的默认模型；不需要另建 profile。

桌面配置不存在时使用 ACP 自身的模型配置。配置无法读取、YAML 损坏或提供方包含动态表达式时明确报错。当前未复用其他自定义模型插件或任意 profile；需要另外适配。会话绑定保留建立时的配置主目录；目录改变后仍由适配器尝试恢复原会话，找到并恢复成功就继续，失败时保留记录并显示原因。

## 数据与配置

通过 `npm start` 启动时，源码版与桌面版共用系统应用数据目录。该目录下的 `ai/state.sqlite3` 保存连接配置、会话绑定与每轮执行结果，`ai/workspace/` 作为 Harness 的学习工作目录；网页消息、机器人等个人记录保存在 `app.sqlite3`，浏览器只保留缓存。

模型密钥和账号凭据仍由 Harness 自身管理，不复制进本服务的数据库、网页或日志。Harness 的外部会话由它自己的持久化机制管理；SolveMate 保存外部编号，以便恢复同一会话。

| 环境变量                  | 用途                                                                                    |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `SOLVEMATE_LOCAL_DATA`    | 修改本机服务的数据目录，测试时可使用独立位置                                            |
| `SOLVEMATE_LOCAL_ORIGINS` | 逗号分隔的受信任网页来源；默认允许本机 4173、5173 端口，统一启动时按实际网页端口设置    |
| `DSH_HOME`                | 可选，由 Harness 自身解析；修改后需要同时保留原有外部会话与配置，否则旧绑定可能无法恢复 |

服务只监听回环地址，写接口检查 Origin、JSON 内容类型及客户端请求头，读接口检查客户端请求头。请勿把本服务的端口或 `/local-api/` 公开到互联网。公网静态网页直接控制本机 Harness 的配对与连接方式尚未实现。

## 已确认的协议边界

DeepSeek Harness `0.2.2-rc.2` 已验证原生模型目录、会话恢复、正文增量、停止与一次性权限。默认关联当前页时传递该页文字，没有可提取文字时提供原 PDF 路径与页码；用户明确选择一个或多个页码时，传递原 PDF、固定版本和页码范围，由 Harness 读取指定页面；选段继续传递实际文字。PPTX 先转换为阅读 PDF，再按相同规则处理。

会话恢复按原编号读取原生跟随快照并加载模型选择，不通过 `session/create` 替代恢复。网页历史由 SolveMate 保存；恢复错误会明确显示，不创建空会话替代。请求编号用于去重，同编号不同内容会被拒绝。服务重启时把未结束执行标为中断，已收到的回复继续保留。

程序位置和配置目录变化不直接阻止恢复；删除后重新配置同一服务也使用原生会话编号继续查找。DSH 未找到可恢复会话、原会话被其他连接占用和原生工作目录不匹配分别提示；连接断开、超时和账号错误保留实际原因。Hermes 使用严格的 `session/load`，不使用找不到会话时可能另建会话的恢复入口。

DSH、Hermes 和 Codex 的连接检测均不创建或恢复测试会话；历史检测记录保留但不参与当前检测。检测成功只证明程序和目录可用，不代表模型鉴权、额度和实际调用已经验证。

`GET /local-api/v1/turns/{id}/events` 通过 SSE 发送完整执行快照，保留读接口的客户端请求头校验。状态和正文变化后推送，每 5 秒发送心跳；客户端断线后查询同一请求并重连，旧服务不支持该接口时使用查询。关闭网页连接不会取消模型执行，停止由独立接口处理。

DSH 原生 `session/follow` 返回生成中的文字增量，适配器按生成与增量序号去重，再以持久化正文校正。订阅断线最多重连三次，恢复同一执行，不重发问题。思考只显示状态，不展示正文或逐片段重复保存。停止确认后保留部分正文并退出对应 Host；权限等待期间断线或 Host 意外退出时显示中断，保留原会话编号，下一轮仍可恢复。

网页展示 Harness 发起的权限请求，只提供当前操作的一次性允许或拒绝；Harness 自身已经配置的授权规则仍由其管理。温度、个人长期记忆、Skill 安装和 RAG 配置没有在本特性中接入，既有偏好不会被清除。

## 检查

在仓库根目录执行：

```bash
apps/server/.venv/bin/ruff check apps/local
apps/server/.venv/bin/ruff format --check apps/local
apps/server/.venv/bin/python -m pytest apps/local/tests -c apps/local/pyproject.toml
```

普通测试不调用模型。需要真实 Harness 验证时，显式设置程序和模型后执行 `tests/test_live_acp.py`；测试会产生真实模型请求，使用临时工作目录和新会话，并验证提问、追问、进程重启后的恢复。

```bash
SOLVEMATE_LIVE_DSH='/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh' \
SOLVEMATE_LIVE_MODEL='["deepseek-account","deepseek-flash"]' \
apps/server/.venv/bin/python -m pytest apps/local/tests/test_live_acp.py -c apps/local/pyproject.toml
```

模型值仅为本机已验证的示例，应使用自己连接检测返回的实际值。Windows 可使用 PowerShell 的 `$env:SOLVEMATE_LIVE_DSH` 和 `$env:SOLVEMATE_LIVE_MODEL` 设置，再通过虚拟环境的 `python.exe` 运行相同测试。

macOS 实际验证与 Windows 启动适配测试分别记录在 [003 设计](../../docs/features/003-ai-harness-connection/design.md)。Windows 的真实账号调用与安装运行仍需在实机验收。

Hermes 与多服务数据结构、兼容方式和验证结果见 [004 设计](../../docs/features/004-hermes-harness-adapter/design.md)。Hermes 的真实调用已在 macOS 验证；Windows 原生启动参数、候选路径和进程管理通过自动测试，实机调用仍待验收。

Codex 的接口映射、适配边界及验证结果见 [005 设计](../../docs/features/005-codex-harness-adapter/design.md)。Codex 已在 macOS 完成真实提问、换模型、停止和恢复；Windows 仍待实机验收。

## AI 配置与对话数据

共享定义位于 `packages/contracts/ai-metadata.schema.json`，TypeScript 类型和本机服务打包的 Schema 由 `npm run contracts:generate` 生成。请求、返回与保存数据使用相同字段定义；`npm run contracts:check` 检查生成文件是否同步。

左下角管理外部连接及检测结果；全局默认独立引用已连接服务中的模型。机器人与对话只选择已连接的服务、模型和推理等级，不处理程序查找与连接检测。机器人未单独配置时使用全局默认，新对话保存明确的服务与模型。每轮执行独立保存请求快照、提交信息与结果版本；没有取得原生实际模型时保留为空。配置更新携带期望版本，发生冲突返回 HTTP 409，客户端重新读取配置。

旧 AI 数据库由启动升级流程备份并迁移，原生会话编号保持不变。对话元数据 schemaVersion 为 3；AI SQLite user_version 当前为 7，两者独立维护。应用用户数据由启动升级统一校验与迁移，当前格式为 8；浏览器不导入旧个人数据库，只保存缓存和临时状态。具体约束与验证见 [006 设计](../../docs/features/006-ai-conversation-metadata/design.md)及 [012 本机用户数据保存](../../docs/features/012-local-user-storage/design.md)。

## 资料导入与处理

网页学科下的“学习资料”列表支持 PDF 和 PPTX，单文件上限 100 MiB。原件先保存到 `user/uploads/<资料编号>/<SHA-256 版本>/`；本机 SQLite 记录处理状态和阅读文件。PPTX 由 LibreOffice 转换为 PDF，EmbedPDF 在网页显示原页面；每页文字通过 pypdf 提取。社区服务不接收这些文件。

PDF 原件、PPTX 原件或有序的 JPEG、PNG、WebP 原图保存后，使用同一个本机任务生成正式阅读 PDF。任务使用 LibreOffice 转换 PPTX，使用 RapidOCR 与随包分发的 PP-OCRv6 small 模型补充图表和扫描页的文字层。解析结束或停止后可打开已生成的 PDF，继续解析时复用此前结果。识别指定页成功后更新该页文字层，失败时保留当前结果。停止、超时与退出会终止工作进程。日志记录页码和错误码。详见 [007 PDF 解析与阅读文件发布](../../docs/features/007-personal-materials/design.md#pdf-解析与阅读文件发布)。

PDF 无需安装办公软件。PPTX 需安装 [LibreOffice](https://www.libreoffice.org/download/download-libreoffice/)：macOS 可执行 `brew install --cask libreoffice`；Windows 使用社区安装程序。服务优先查找 PATH，再检查 macOS 应用目录或 Windows Program Files 目录。非默认路径可在启动前设置 `SOLVEMATE_LIBREOFFICE`，值为 `soffice`、`soffice.com` 或 `soffice.exe` 的完整路径。macOS 无界面转换会同时加载系统与 LibreOffice 自带字体；未安装课件使用的字体时，转换后的排版可能与原课件不同，要求原版排版时可导入课件导出的 PDF。

转换使用独立配置目录，超过两分钟会停止本次转换。缺少转换器或文件损坏时保留原件，可在网页重试。应用退出后可继续上次中断的任务。在同一学科重复导入同一文件复用原资料；不同学科分别保留资料记录。调整所属学科只改变归属，不改变文件编号和历史引用。原件或阅读文件丢失时可重新导入原文件恢复。

`SOLVEMATE_USER_DIR` 可指定本机数据根目录。`npm start` 未指定时使用与桌面版相同的系统目录：macOS 为 `~/Library/Application Support/SolveMate/data`，Windows 为 `%APPDATA%\SolveMate\data`。`SOLVEMATE_MATERIALS_DIR` 可单独指定上传资料目录，默认是数据根目录下的 `uploads/`；已有 `SOLVEMATE_LOCAL_DATA` 仍指定 AI 数据目录。测试应显式指定独立目录，不使用正式资料。

| 接口                                                      | 用途                                                             |
| --------------------------------------------------------- | ---------------------------------------------------------------- |
| `GET /local-api/v1/materials`                             | 资料列表；`processing=true` 返回解析进度，`X-SolveMate-Material-Errors` 记录未能读取的记录数 |
| `POST /local-api/v1/materials?filename=...&courseId=...`  | 上传原件，正文为 `application/octet-stream`；课程可不填写        |
| `PATCH /local-api/v1/materials/{id}/course`               | 通过 `courseId` 与 `expectedRevision` 调整归属，原编号和版本不变 |
| `POST /local-api/v1/materials/{id}/retry`                 | 重试失败的处理，不重复上传                                       |
| `POST /local-api/v1/materials/{id}/{version}/ocr`         | 停止、继续、重试或识别指定页                                       |
| `GET /local-api/v1/materials/{id}/{version}/reader`       | 读取固定资料版本的正式 PDF，响应包含阅读文件修订                    |
| `GET /local-api/v1/materials/{id}/{version}/pages/{page}` | 取得对应页面文字                                                 |

所有资料接口沿用本机服务的 Host、Origin 和 `X-SolveMate-Client` 检查。文件名只作显示，不参与磁盘目录拼接。引用统一保存资料编号、固定版本和页码；当前页引用额外保存发送时的文字快照，明确选择页码时由本机服务向 Harness 提供正式阅读 PDF 路径和页码。文字选段作为补充引用随问题发送。

## 用户数据与升级

`user/app.sqlite3` 保存对话、消息、笔记本、笔记、机器人、学科、标签、设置、尚未发送的提问及阅读进度。`user/community/` 保存下载包和清单，数据库保存版本索引与当前指针；`user/ai/` 继续保存已有连接、原生绑定和执行。接口位于 `/local-api/v1/user/`，沿用本机地址、网页来源及客户端标识检查，个人记录不发送到社区服务。

当前选定的本机用户数据目录是唯一正式来源。Web 与桌面版通过本机服务读写。应用升级时，本机服务校验并转换目录中的旧记录，转换前保留备份。

默认上传目录从 `user/materials/` 复制到 `user/uploads/`，复制后逐文件核对 SHA-256，再启用新目录并写入迁移回执。旧目录保留，程序只读写新目录。复制或回执写入中断可重试；两目录存在差异且无回执时拒绝覆盖。显式指定的资料目录保持原位。

本机服务不可达时，网页可查看已有缓存；修改未能保存时保留未确认副本并提示重试，重新打开后可选择恢复。缓存不充当正式记录。完整转移使用“系统设置 → 备份与恢复 → 备份文件”导出和恢复 ZIP。手动复制整个用户目录前应先停止应用，并保留当前目录。跨设备自动同步和定期备份尚未提供。结构和失败处理详见 [012 本机用户数据保存](../../docs/features/012-local-user-storage/design.md)。

## 笔记本 PDF 导出

笔记本右键的“导出 PDF”通过本机 Chrome、Chromium 或 Microsoft Edge 无界面打印，不调用 AI，不上传笔记。服务优先从 PATH 查找程序，再检查 macOS 应用目录或 Windows 的 Program Files、LocalAppData。非默认安装可设置 `SOLVEMATE_PDF_BROWSER` 为浏览器可执行文件的完整路径。此要求仅用于生成 PDF，不限制使用 SolveMate 网页的浏览器。

打印使用独立临时配置目录，正文与公式字体由网页内嵌，不读取用户浏览器记录，不加载外部网络资源。导出最多等待 45 秒，失败或取消后清理本次进程和临时文件。首版导出文字、代码、公式和表格；远程图片保留替代文字，不主动请求图床。网页默认下载 PDF，Chrome／Edge 等支持文件保存选择器的浏览器也可以选择路径；其他浏览器按自己的下载设置保存。

## 文件导出

`GET /local-api/v1/user/exports/directory` 返回系统下载目录；`POST /local-api/v1/user/exports/save?filename=...` 接收 JSON 或 PDF 并写入该目录，返回实际文件名与位置。同名文件自动添加数字后缀，不覆盖已有文件；接口不接受任意目标路径，遵循现有来源及客户端标识检查。笔记本 PDF 的生成接口保持不变。

### 学习时长

`GET /local-api/v1/user/study` 读取每日统计，`POST` 提交时间段和数据目录编号。统计保存在 `user/app.sqlite3` 的 `study_days` 表中，与整份页面记录分别更新；合并重叠时间段，重复提交不增加时长。规则与验证见 [017 学习时长统计](../../docs/features/017-study-time/spec.md)。

## 完整数据备份与恢复

网页入口为“系统设置 → 备份与恢复”。左栏的“备份文件”用于导出和恢复 ZIP，“用户数据”用于查看或更改当前目录，“操作记录”用于处理当前失败并检查本机数据。本机服务生成的 ZIP 包含个人记录数据库、AI 数据库、上传原件及派生文件、已下载内容及历史版本、AI 工作目录。备份不包含 `backups/`、代码或第三方 Harness 的登录信息与原生会话存储。恢复写入当前实例正在使用的数据目录。桌面版和源码版均支持更改目录，具体生效时机见[数据路径设置](../../docs/features/018-data-backup/spec.md#用户数据路径)。

恢复前校验格式、文件摘要和数据库，再自动生成 `backups/before-restore-<时间>-<编号>.zip`。替换期间暂停新业务请求，已有问答、连接检测、资料转换须先完成；替换失败回退原数据，进程中断则在下次启动时处理恢复记录。原资料与原生会话编号保留；恢复后的保存版本提高，旧窗口需要刷新后继续。输入框中尚未发送的提问保留，未保存的表单修改由现有恢复机制保护。

接口为 `POST /local-api/v1/user/backups/export`、`POST /inspect`、`POST /{token}/restore`，均要求既有本机网页访问凭据。ZIP 上限为 4 GiB，展开后上限为 8 GiB；默认导出直接写系统下载目录，选择其他位置时向浏览器流式传输。详细规则见 [018](../../docs/features/018-data-backup/spec.md)。

## 本机检查与诊断日志

“备份与恢复 → 操作记录”中的“检查本机数据”会只读检查学习记录库和 AI 会话库。“导出诊断日志”会保存本次检查结果、最近的浏览器操作失败和本机错误，正文、配置值与凭据不进入导出文件。

本机错误按行保存到当前用户数据目录的 `logs/error_YYYY-MM-DD.log`。日志保留最近 14 天，单个当前文件达到 256 KiB 后轮转一份；启动读取、数据读写、学习时长异常、连接检测和 AI 回复失败或中断均使用同一规则。详细字段和清理规则见 [014 状态入口设计](../../docs/features/014-status-bar/design.md#本机检查与日志保存)。
