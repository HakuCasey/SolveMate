# 016 技术设计

`ExportDialog` 统一管理文件名、位置、确认、用时、成功停留及失败重试。机器人和笔记本只提供导出格式、图标与生成文件的函数；文件保存集中在 `exports/files.ts`，不各自维护保存流程。

默认位置通过本机服务解析下载目录。Windows 使用 Known Folder API，支持系统重定向；macOS 使用用户下载目录。默认导出由本机服务写入并返回实际文件名，不能把浏览器收到下载请求当作文件已保存。自选目录使用浏览器 File System Access API；权限失败保留窗口，允许重新选择或返回下载目录。网页不能读取浏览器未授权的任意目录。

下载目录写入接口接收 PDF、JSON、Markdown 或 ZIP 和单个合法文件名，按类型校验并限制体积，不接受目录参数。同名文件通过独占创建添加后缀；写入失败删除本次未完成文件，已有文件保留。浏览器选定目录时使用同样的同名处理规则。

机器人配置文件使用 `format: "solvemate.robot"`、`version: 1` 和 `robot` 字段。`robot` 复用共享 `Robot` 类型及 Schema 校验，不复制一套机器人字段。导入时生成 UUID、将修订号重置为 1，以同一保存操作新增记录。AI 选择保留引用，安装路径与凭据由外部连接记录管理，不写入导出文件。

目录授权按 [File System Access API](https://developer.mozilla.org/en-US/docs/Web/API/Window/showDirectoryPicker) 实现，不引入新的 UI 框架或导出依赖。

## 机器人列表与数量限制

数量上限在 `packages/contracts/robot-limits.json` 维护，由既有生成命令同步至 Python 包；列表计数、入口判断与保存校验读取同一值。名称校验集中在机器人状态函数，页面负责标红和提示；本机保存再次检查新增或改名是否产生重名，不因已有重名阻止读取用户数据。

机器人列表与编辑区采用工作区共用的标题栏。机器人名称过长时单行省略，悬停可查看全名。
