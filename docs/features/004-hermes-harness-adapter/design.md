# Hermes 适配与连接、会话的数据设计

## 职责

- `transport.py` 负责 ACP JSON-RPC 收发、请求超时、通知、权限回调及所属子进程的退出。
- `adapters/dsh.py` 与 `adapters/hermes.py` 分别负责启动入口、配置目录、模型选项与会话加载的协议差异。注册表按服务和稳定连接编号取得适配器。
- `connections.py` 负责多项连接、各自的协议客户端与运行进程、已加载会话和适配器各自的连接检测流程。
- `service.py` 统一管理提问、绑定、执行状态、正文、停止、权限与 SSE。界面接收同一种执行快照，不处理原生通知的差异。

DSH 保留原有桌面模型补丁处理。Hermes 通过 `hermes acp` 启动，使用 Hermes 自身配置；SolveMate 进程不导入 Hermes 的 Python 包，也不修改其全局模型配置。旧版推理等级兼容入口由 Hermes 自己的隔离 Python 运行。

## 稳定编号与保存

本特性涉及两项稳定连接：`deepseek-local`、`hermes-local`；Codex 的 `codex-local` 由 [005](../005-codex-harness-adapter/design.md)定义。`connections` 表分别保存配置与模型目录；`config` 保留全局默认，兼容既有接口。升级时将原 DSH 配置加入连接表，并给旧绑定补充 `deepseek-local`，原生会话编号保持不变。

`bindings` 按 SolveMate 对话编号与连接编号保存、原生会话编号、程序位置、工作目录及 Harness 配置目录。创建原生会话前先保存待确认绑定，获得编号后再补全；结果不明时不自动再次创建。每轮执行保存实际使用的连接、机器人与模型。切换服务保留各自关联，切换机器人建立新对话；共同规则由 [006 对话元数据设计](../006-ai-conversation-metadata/design.md)维护。

网页使用 `Conversation.aiConfig` 保存当前服务、模型和推理等级，`bindings[]` 保存各服务的原生关联。网页携带目标服务已知的原生编号；本机缺少关联时先按该编号恢复，明确找不到时由用户确认是否新建。不得使用本地历史悄悄替换原生会话。

## 协议差异

| 操作     | DSH                              | Hermes                                             |
| -------- | -------------------------------- | -------------------------------------------------- |
| 启动     | DSH 原生 Host           | `hermes acp`                                       |
| 模型目录 | 本机 Host `session/modelCatalog` | Hermes 原生模型目录 SDK                            |
| 切换模型 | `session/selectModel`            | `session/set_model`                                |
| 恢复     | `session/follow` 快照并核对会话编号 | `session/load`，要求 `loadSession` 能力            |
| 新建     | `session/create`                | Gateway `session.create` 指定模型后由 ACP 严格加载 |
| 检测结束 | 关闭目录客户端                   | 关闭客户端，不创建或加载会话                       |

选择 Hermes 的严格加载接口，是因为部分旧实现的 `resume` 会在找不到会话时新建。SolveMate 不接受这种替换行为。加载时原生回放发生在新轮次通知映射建立之前，不把历史内容当作本轮回复。

各服务的进度与权限通知按“连接编号 + 原生会话编号”定位，避免编号相同的服务互相干扰。停止只发送给该轮所属进程；关闭 SolveMate 只关闭自身持有的 ACP 客户端，不直接终止用户的 Hermes Gateway。当前 DSH、Hermes 与 Codex 均支持按原生编号同步会话名称；归档仍是本地对话状态，不修改第三方会话。改名须核对原生结果，不用本地成功替代原生确认。公共会话结果、执行事件与 Codex app-server 接口见 [005 设计](../005-codex-harness-adapter/design.md)。

Hermes 接受提问后，ACP 适配器将 Gateway 返回的 `admission_id` 保存为本轮原生编号。恢复时用 `prompt.receipt` 查询原会话的指定编号，核对会话与受理编号后读取执行状态和最终回复。缺少受理编号的旧执行不能用会话最后一条回复代替。

## 连接检测

Hermes 通过安装自身提供的原生目录 SDK 读取模型列表，不创建、恢复或命名原生会话。DSH 使用临时 Host 读取 `session/modelCatalog`，Codex 查询账号、配置与模型；三项服务的界面使用同一套连接状态和检测结果，协议差异只保留在各自适配器中。

每项服务使用独立的检测锁；同一服务已有检测时返回 `detection_busy`，不排队重复执行，也不把已保存的配置显示为检测成功。检测设置明确的超时，结束、取消或失败后清理本次临时客户端与进程，不能留下后台进程。网页在检测期间显示“检测中…”，超过 5 秒再显示等待说明；HTTP 超时与本机服务无法连接分别报错，不编造百分比或阶段进度。

## 启动与平台

优先从 PATH 查找原生 `hermes` 命令。找不到时，网页显示程序路径，并尝试一次系统对应的候选位置。macOS 候选为 `~/.local/bin/hermes`；Windows 候选为 Hermes 数据目录下 `bin/hermes.exe`，对应官方源码安装器发布的 CLI 入口；MSIX 使用系统执行别名，其他安装位置可以手动填写。

`HERMES_HOME` 使用本机服务继承的环境变量；未设置时遵循 Hermes 的平台默认：macOS 为 `~/.hermes`，Windows 为 `%LOCALAPPDATA%/hermes`。启动使用参数数组，不经 shell 拼接。Windows `.cmd`、`.bat` 和仅安装于 WSL 的命令需要另外适配。

## 参考

- [Hermes Windows 原生安装说明](https://hermes-agent.nousresearch.com/docs/user-guide/windows-native)
- [Hermes ACP 官方说明](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp)
- [Hermes ACP 集成](https://github.com/NousResearch/hermes-agent/blob/main/website/docs/user-guide/features/acp.md)、[原生 ACP 创建逻辑](https://github.com/NousResearch/hermes-agent/blob/main/acp_adapter/gateway_server.py)、[Gateway 创建参数](https://github.com/NousResearch/hermes-agent/blob/main/gateway/session_policy.py)

## 推理等级适配

优先读取 ACP 会话的 `configOptions` 并通过 `session/set_config_option` 设置推理等级；设置后核对接口返回值。旧版 Hermes 未提供该选项时，通过所选安装自己的 `--print-runtime-command` 解析运行命令，复用 Hermes 的依赖环境和 Gateway SDK，读取该安装提供的等级及当前会话值。设置复用 Hermes 的 `PreparedMutations` 会话操作，并重新读取确认。兼容代码只在 Hermes 适配器维护，界面与公共执行服务继续使用统一的等级元数据。Hermes 的等级属于会话，目录中的各个模型共享这些原生选项，切换模型后仍可选择推理等级。

兼容调用不修改 Hermes 安装文件、全局模型配置或其他会话，不发送控制命令给模型。路径及系统差异由 Hermes 运行命令负责，SolveMate 不猜测 Python 安装位置。会话创建和恢复时读取等级元数据，在提问前应用用户保存的等级；不能核实生效时返回具体错误，保留原会话绑定。

## 按所选模型初始化

Hermes 当前的 ACP `session/new` 会按默认配置创建会话，不接收模型参数。适配器使用安装自身的 `--print-runtime-command` 取得隔离 Python 入口，在该环境中运行 `hermes_gateway.py`。目录、SDK 能力检查和原生创建均通过此入口，SolveMate 不导入 Hermes 包、不猜测 Python 路径、不复制凭据。

- 检测读取原生目录 SDK，不实例化模型 Agent，不创建、恢复或命名检测会话。模型编号与 ACP 选择接口一致，推理选项由安装自身提供。旧检测记录保留但不再参与检测。
- 正式创建使用 Gateway `session.create`，提供方和模型由 Hermes 自己的 `parse_model_input` 解析，并显式传入创建请求；ACP 来源、工作目录和审批策略与原生 ACP 创建保持一致。默认模型不参与新建。全局配置保持原值。
- 公共服务接收原生编号后先保存绑定及本轮原生编号，再调用适配器加载选项。Hermes 通过 `session/load` 加载该编号，后续模型选择、推理等级、回复、停止和权限交互继续使用 ACP。加载或选项读取失败时保留已知编号，下次恢复同一会话。
- 旧会话继续按已有编号严格加载，不通过创建接口替代。新建结果不明时保留原状态，不重复创建；SDK 或严格加载能力不可用时说明需要更新 Hermes，不回退到默认模型。
- 运行入口、请求、模型目录及返回编号均需有效；超时和取消清理本次辅助进程，不停止用户 Gateway。原生异常只返回固定错误码与说明，不把凭据和原始诊断转发到网页。

### ACP 握手与默认提供方认证

Hermes 的 ACP `initialize` 会调用 `build_auth_methods`，后者通过 `resolve_runtime_provider()` 解析全局默认提供方及凭据。默认提供方为 Nous 时，认证方式查询可能触发浏览器验证，发生在正式会话的所选模型生效之前。创建时显式传入模型不能覆盖这一步。

本机适配器使用 Hermes 生成的隔离 Python 运行环境启动 `hermes_acp.py`，继承其 `GatewayACPAgent`。握手报告 ACP 能力，不查询默认模型凭据。真实模型认证仍由 Hermes 原生会话负责；创建、严格加载、推理等级、权限及取消沿用原生实现。不修改 Hermes 安装、全局默认配置、凭据文件或用户会话。

### 最终正文与流式正文

Hermes 在结束时可能修订正文或附加工具执行说明。原生 ACP 将最终正文与流式正文按字符串前缀比较；流式内容含额外空行且最终正文附加说明时，可能再次发送整篇内容。本机 ACP 扩展在原生结束处理确需发送正文时，明确发送此前已结束的内容段与最终正文，并在 `_meta.solvemate.textMode` 标记 `snapshot`。公共 ACP 事件转换为已有的 `text`、`replace` 事件，执行服务据此替换当前回复，不通过比较或删除重复字符串处理。普通流式片段仍按增量追加，原生的取消、重放抑制与工具收尾判断保留；不同会话分别维护完成正文。
