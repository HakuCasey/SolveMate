# 参与开发

欢迎提交问题、文档修正和代码改动。报告问题时，请说明复现步骤、浏览器或 Python 环境、实际结果和预期结果；避免提交个人学习记录、API 密钥或其他凭据。

## 运行与检查

网页安装与启动见 [README](README.md#本地启动与访问)，Python 服务见[社区内容服务](apps/server/README.md)和[本机 AI 服务](apps/local/README.md)。从下载代码到本地运行、Windows 桌面打包的完整流程见[开发指导](docs/development.md)。前端使用 Node.js 24、npm 11 验证，后端支持 Python 3.12 及以上，当前验证环境为 Python 3.14。

日常修改先运行相关测试和必要检查；界面变更完成后构建当前运行版本。提交前在仓库根目录执行完整检查：

```bash
npm ci
npm run check
npm run format:check
npm test
npm run build
```

后端修改后，在 `apps/server` 的虚拟环境中执行：

```bash
ruff check .
ruff format --check .
python -m pytest
python -m pip check
python -m build --wheel --no-isolation
```

本机 AI 服务的检查命令见其 README。真实模型测试需要显式配置程序与模型；普通测试及 CI 不依赖账号或模型额度。

`npm test` 同时运行网页、启动脚本测试和 `packages/deepmerge/` 的安全补丁测试。依赖升级还应执行 `npm audit` 与 `npm audit --omit=dev`，根级 override 的原因及移除条件见[架构说明](docs/architecture/overview.md#依赖安全修复)。

修改 AI 配置与对话的共享字段时，先更新 `packages/contracts/ai-metadata.schema.json`，运行 `npm run contracts:generate`，同步两端转换逻辑和共享测试样例；`npm run check` 会检查生成文件是否同步。

改动社区内容接口后，从 `create_app().openapi()` 重新生成 `packages/contracts/content-api.openapi.json`，同步客户端校验与接口说明。修改内容资产时检查资料编号、版本、页码索引、章节锚点和记忆来源引用，并运行发布测试。

功能变更应同步更新[测试清单、缺陷状态与回归脚本](docs/testing.md)。`npm run check` 会检查用例编号和脚本索引；具体用例的执行结果与覆盖范围分别维护。

同时按影响面核对用户手册及截图、README、官网、计划、特性规格与设计、架构和相关服务说明。当前规则发生变化时直接修改原说明，不仅在文末追加新规则；带日期的历史验证保留适用范围。删除文档或改动标题后检查引用链接，截图更新后检查所有复用位置。程序实现、测试通过、构建、远端部署和安装包发布分别记录，不能互相替代。

## 提交改动

特性背景、需求和验收标准位于 `docs/features/编号-名称/spec.md`，必要的技术设计位于同目录 `design.md`。模块职责和主要功能见[系统架构](docs/architecture/overview.md#模块架构)。特性使用全局编号，可以涉及多个模块；规格和设计应写明对应功能、协作方式及前置依赖。PR 说明应写清具体问题、改动后的行为和实际运行的验证。当前未实现的能力应保留为待办，不写成已交付。

不要提交 `node_modules/`、虚拟环境、`.env`、构建产物或 `.content/` 发布目录。代码日志使用英文，必要注释使用中文；沿用现有工具默认检查和代码写法。

新增或升级网页运行依赖后，执行 `npm run licenses:generate`，一并检查第三方声明。许可证脚本遇到缺失原文时会报错，应从对应上游核对后补充，不能直接给第三方代码套用项目许可证。

提交自己有权贡献的内容。贡献纳入本项目后按 [MIT](LICENSE) 分发；第三方内容应附上来源和适用许可。
