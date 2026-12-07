# SolveMate 官网

官网介绍产品、用户指南和源码运行方式。页面和样式在本目录维护，标志与界面截图分别复用应用资源和[用户手册](../product/manual/README.md)。

首屏的丽泽背景和导航栏的淡墨六爻分别位于 `assets/lize-ink.jpg` 和 `assets/lize-hexagram-header.png`。

架构图在 `assets/architecture.drawio` 中保留宽屏和窄屏两页，修改图源后同步导出 `architecture.svg` 和 `architecture-mobile.svg`。

## 安装包版本

官网的 Mac 和 Windows 下载版本记录在 [`website-downloads.json`](website-downloads.json)。需要更换官网安装包时，确认对应的 GitHub Release 安装包可下载，手动修改清单中的平台版本，再部署官网。官网仍在提供的安装包须保留在 GitHub Releases。

应用内「检查更新」读取 GitHub Pages 上的 [`downloads.json`](downloads.json)。发布新安装包并确认可下载后，只更新这个文件中的对应平台版本，已安装用户即可在应用内检查并下载新版。

## 安装包下载量

Mac 和 Windows 安装包的累计下载次数可在 [GitHub Releases API](https://api.github.com/repos/HakuCasey/SolveMate/releases) 的 `assets[].download_count` 字段查看。

## 本地预览

从仓库根目录运行：

```sh
node scripts/build-website.mjs
python3 -m http.server 4321 --bind 127.0.0.1 --directory dist/website
```

打开 [http://127.0.0.1:4321/](http://127.0.0.1:4321/)。官网可独立构建和预览，无需启动 SolveMate。

## GitHub Pages 发布

在仓库的 **Settings → Pages** 中将 **Source** 设为 **GitHub Actions**。官网文件或社区内容更新合入 `main` 后，**Publish website** 会自动部署。也可以从 **Actions → Publish website** 手动运行。运行完成后可从部署记录中打开官网地址。

发布流程只上传 `dist/website/`。其中 `community/` 由现有发布命令生成，包含公开目录、课程包和教研技能。每次发布前会从 Pages 读取上一份目录并校验其列出的文件，保留已发布的历史版本。

## 发布发现目录

公开源文件为 `data/discovery.json`，发布开关位于 `data/catalog.json`。修改条目时保留稳定 ID，只有核实过来源后才更新核实日期。将内容变更合入 `main` 后，现有 **Publish website** 自动校验并发布，无需发布新版安装包。

客户端先读取 `https://hakucasey.github.io/SolveMate/community/catalog.json` 中的 `discovery.version`，再按需获取 `discovery/{version}.json`。版本为快照内容的 SHA-256。发布器先写入快照，再替换总目录，并保留历史版本。源文件无效或历史内容校验失败时停止发布。

用户每次进入「发现」或点击订阅旁的刷新图标时检查更新；版本相同不重复下载。页面停留期间不自动刷新。

本地复现官网内容构建：

```sh
node scripts/build-website.mjs
apps/server/.venv/bin/solvemate-publish --data-dir data --content-dir dist/website/community --previous-url https://hakucasey.github.io/SolveMate/community
```

部署完成后，核对公网总目录的发现版本及对应快照哈希，再用客户端刷新确认可见。网站版本、发现内容版本与桌面安装包版本各自维护，发布发现内容不改变安装包下载版本。
