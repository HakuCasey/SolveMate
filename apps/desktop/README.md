# SolveMate 桌面应用

桌面应用复用 `apps/web/` 的界面和 `apps/local/` 的本机接口。Electron 负责窗口、单实例和本机服务生命周期；个人数据默认写入系统应用数据目录。

启动页的窗口标题为 SolveMate，进入应用后显示当前主页面名称，并随左侧导航切换；Mac 顶部与系统窗口标题一致。

## 准备构建环境

先按仓库根 README 准备 Node.js、Python 环境和项目依赖，再安装桌面构建工具。本机构建要求 `apps/server/.venv` 中以可编辑方式安装 `apps/local`（根 README 的 Python 环境步骤已包含），否则 PyInstaller 会跳过 `solvemate_local` 的校验 schema 收集，打包出的本机服务启动时会因找不到 schema 而失败。

```bash
apps/server/.venv/bin/python -m pip install -r apps/desktop/requirements-build.lock
```

Windows PowerShell 使用：

```powershell
apps\server\.venv\Scripts\python.exe -m pip install -r apps\desktop\requirements-build.lock
```

## 构建

在仓库根目录执行：

```bash
npm run desktop:package
```

该命令生成当前操作系统的未压缩应用目录。生成安装包使用：

```bash
npm run desktop:make
```

macOS 和 Windows 必须分别在对应系统上构建。macOS 生成 DMG，Windows 生成 Setup.exe；输出位于 `apps/desktop/out/`。

Windows 的应用程序和窗口共用 `apps/desktop/assets/icon.ico`。替换图标时，应保留各尺寸图像的透明圆角。

构建时会重新生成桌面网页和 Python 本机服务。桌面网页不注册 PWA Service Worker。本机服务包含 Python 运行环境和运行依赖，安装后的用户无需安装 Node.js 或 Python。

## 应用更新

`Publish macOS installer` 由与桌面软件版本匹配的 `vX.Y.Z` 标签触发。发布任务构建并校验 DMG，再上传到对应的 GitHub Release。需要重发同一版本时，将版本标签重新指向已验证的提交并推送；新包校验成功后，发布任务替换该版本的旧 Release，保留同版本下载地址。

Windows 用 `Publish Windows installer` 为对应版本上传 Setup.exe。安装包上传并确认能下载后，更新[应用内更新清单](../../docs/website/downloads.json)中的对应平台版本，让用户在应用内获取新版。官网安装包按[官网发布规则](../../docs/website/README.md#安装包版本)手动更换。

Mac 和 Windows 从「应用更新」检查并下载安装包，下载完成后由用户打开安装包并覆盖安装。

### Mac 发布与同版本重发

在仓库根目录执行。发布权限由 GitHub Actions 的 `GITHUB_TOKEN` 提供，本机只需已有的 Git 推送权限，无需另外配置 GitHub CLI 凭证。

1. 新版本先修改 `apps/desktop/package.json` 的 `version` 并同步锁文件；同版本重发保持版本号不变。按[测试说明](../../docs/testing.md)完成提交前检查，提交代码并推送 `main`，在 [Check](https://github.com/HakuCasey/SolveMate/actions/workflows/check.yml) 确认检查结果。
2. 新版本创建、推送匹配的标签：

   ```bash
   release_version=$(node -p 'require("./apps/desktop/package.json").version')
   git tag -a "v$release_version" -m "SolveMate v$release_version"
   git push origin "refs/tags/v$release_version"
   ```

   已发布版本需要重发时，保持版本号不变，改为执行：

   ```bash
   release_version=$(node -p 'require("./apps/desktop/package.json").version')
   release_old_tag=$(git ls-remote origin "refs/tags/v$release_version" | cut -f1)
   test -n "$release_old_tag" &&
     git tag -fa "v$release_version" -m "SolveMate v$release_version" &&
     git push --force-with-lease="refs/tags/v$release_version:$release_old_tag" origin "refs/tags/v$release_version"
   ```

3. 在 [Publish macOS installer](https://github.com/HakuCasey/SolveMate/actions/workflows/mac-release.yml) 等待成功。任务核对标签与软件版本，构建 ARM64 DMG，验证架构、代码签名及磁盘映像；全部通过后才替换同版本旧 Release 并上传新包。构建或校验失败时，旧 Release 保留。
4. 在 [Releases](https://github.com/HakuCasey/SolveMate/releases) 核对版本、提交、DMG 下载链接和资产 SHA-256。新版本按上文更新官网与应用内清单；同版本重发沿用现有下载地址。
5. 本机已有同一提交构建的 `apps/desktop/out/mac-arm64/SolveMate.app` 时直接安装，无需重复下载安装包；没有本机构建时再使用 Release 的 DMG。退出正在运行的应用，将完整 `SolveMate.app` 替换到 `/Applications/`，再从该位置启动，确认版本及已有用户数据；保留 `~/Library/Application Support/SolveMate/`。同版本重发不触发版本号升级提示，需手动覆盖安装。


### Windows 发布与同版本重发

1. 确认 `vX.Y.Z` 标签及对应 Release 已存在，标签中的桌面版本与目标版本一致。Windows 与 Mac 使用同一版本标签的源码。
2. 打开 [Publish Windows installer](https://github.com/HakuCasey/SolveMate/actions/workflows/win-release.yml)，点击「Run workflow」，在「Use workflow from」切到「Tags」，选择目标标签，再点击「Run workflow」。使用已登录的 GitHub 页面即可运行，无需本机发布凭证。
3. 等待任务成功。任务在 Windows 上构建 NSIS 安装程序，并将 `SolveMate-X.Y.Z-x64-Setup.exe` 上传到对应 Release；重发时覆盖同名 Windows 包，保留 Mac 包。
4. 在 Release 核对安装包可下载及 SHA-256，再将 `docs/website/downloads.json` 和 `docs/website/website-downloads.json` 的 `win32-x64` 更新为已发布版本，提交并推送 `main`。等待 `Publish website` 成功，确认官网 Windows 按钮和公网更新清单已更新。


## 当前限制

- Mac 安装包适用于搭载 Apple 芯片的 Mac。
- macOS 和 Windows 的 CI 执行 `desktop:package`。主分支和手动触发的 Check 还会在打包应用中验证 PPTX 导入。Windows 运行器另建两个隔离测试安装包，验证安装、应用内下载与覆盖升级、文件定位及窗口还原。验收边界见[桌面测试说明](../../docs/testing.md#桌面安装与更新验收)。
- 社区内容服务不装入客户端。可在“发现 → 社区内容 → 社区设置”保存服务地址；未连接服务时仍可使用已保存的资料和技能。
- PPTX 转换仍需另装 LibreOffice；PDF 不需要。

具体范围和验证见 [020 特性规格](../../docs/features/020-desktop-application/spec.md)与[设计说明](../../docs/features/020-desktop-application/design.md)。

## 桌面回归

仓库根目录的 `playwright.desktop.config.ts` 启动实际打包的应用，并检查 `app.isPackaged`、独立用户目录与冻结服务。默认可执行文件为 macOS ARM64 的构建产物；其他平台通过 `SOLVEMATE_DESKTOP_EXECUTABLE` 指定；涉及 Finder、进程查找和 macOS 关闭窗口行为的用例仍需按目标系统适配，不能据此宣称 Windows 验收通过。不要用 `npm run dev` 或浏览器访问代替桌面执行。

```bash
SOLVEMATE_DESKTOP_TEST_DIR=.debug-instances/desktop-audit \
SOLVEMATE_DESKTOP_TEST_CONTENT_URL=http://127.0.0.1:8000/api/v1 \
npm run test:desktop -- --output=test-results/desktop-audit
```

社区源须先启动并允许桌面来源 `http://127.0.0.1:43127`。每轮使用新的隔离目录；真实 AI 用例默认跳过，需按[测试说明](../../docs/testing.md)显式启用专用账号配置。

启动错误通过本机服务的结构化结果显示具体原因及目录。健康检查与版本查询共用 Electron ClientRequest；Hermes 交给外部 Python 执行的三个适配脚本必须作为独立资源打包。

### macOS 原生窗口回归

Electron 固定为 44.12.1，避开 Electron 45 丢弃跨屏拖动坐标的框架缺陷（[Electron #55518](https://github.com/electron/electron/issues/55518)）。macOS 使用嵌入式可拖动标题栏与系统窗口按钮；普通窗口的还原尺寸由原生模块保存，跨屏自动压缩与全屏不会覆盖它。macOS 构建需要 Xcode Command Line Tools，Windows 跳过原生模块。

连接双屏并解锁系统后运行 `npm run test:window --workspace @solvemate/desktop`。此命令需要 Xcode Command Line Tools，编译窗口模块及仅用于测试的原生回调驱动，在独立临时用户目录中检查 AppKit 移动回调、移动通知、双向跨屏还原、过大尺寸适配、全屏前后的尺寸保存、尺寸变化来源、普通尺寸保存重开及最小化。尺寸来源测试把构造的 NSEvent 作为控制器方法参数，不向系统派发鼠标事件。测试驱动不进入安装包。可通过 `SOLVEMATE_WINDOW_TEST_ELECTRON` 指定对照运行时，验证回归能在受影响版本中失败。

实机验收须使用实际鼠标：从每块屏幕打开窗口，拖到另一块屏幕，双击标题栏及点绿色按钮；大屏放大后直接拖到小屏，检查拖动抓取点、放大/还原，再全屏退出后反向拖回。普通尺寸放得下时应准确恢复；放不下时等比缩小并保留边界，移回大屏后仍能恢复原大小。核对屏幕位置、鼠标跟踪和全屏状态。程序调用 `setPosition()` 或回调驱动不能代替这部分验收。
