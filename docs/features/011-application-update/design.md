# 011 应用更新实现方案

## 更新与窗口职责

`pwa/update-controller.ts` 集中维护检查、下载、就绪、重载和失败状态，观察同一 Service Worker 注册对象与安装中的 worker。检查复用进行中的请求；检查上限 20 秒，下载上限两分钟。失败后允许重试，超时检测的迟到结果不覆盖新状态；已实际完成安装的版本可以从下载失败状态恢复为就绪。

`pwa/useAppUpdate.ts` 使用浏览器原生注册与更新接口，读取 Workbox 生成的 `sw.js`。Vite PWA 继续生成清单和离线缓存，关闭自动注入的注册脚本，由应用集中注册。检测先按 `no-store` 访问脚本，核对 HTTP 结果和 JavaScript 类型，再请求浏览器检查；仅有旧缓存不能证明应用已经是最新版本。

只有用户点击“更新应用”才向等待中的 worker 发送 Workbox 支持的 `SKIP_WAITING` 消息。等当前窗口的控制器实际切换到新版后，再核对保存状态并重载，不能仅凭 worker 已启用就刷新。启用超过 15 秒时恢复按钮并显示错误。其他窗口启用版本时只显示就绪提示，不替用户重载本页。

表单和本机保存状态决定当前是否可以重载。发生拦截后，气泡根据当前状态显示原因，表单保存或取消时同步更新。脚本接管、超时和临时记录写入等实际更新失败由更新流程记录。

## 重载前保存

`pwa/reload-checkpoint.ts` 使用当前窗口的 `sessionStorage` 保存版本 1 的临时记录，包括当前对话编号、按对话或阅读场景组织的输入草稿，以及应用层的统一阅读状态。位置继续使用已有资料编号和固定版本，各片段保留各自的原文快照，不复制学习数据库或 AI 凭据。

输入草稿由应用层集中管理，聊天输入框使用受控属性。存储写入后核对结果，失败时阻止重载。初始化只读取临时记录，兼容 React StrictMode 的重复初始化。用户数据首次读取结束后，`reload-refresh.ts` 通过现有刷新协调器重新读取已登记的数据；首次读取暂时失败时先自动补读一次，补读成功后继续刷新其他数据，仍失败才保留“加载用户数据”入口。自动流程完成后清除更新临时记录。结构不兼容或损坏时显示恢复错误并保留原数据。普通刷新不生成这份记录，也不触发这次更新后补读。

更新后的入口仍为对话页。阅读状态在重新打开资料时恢复，历史引用仍按原位置定位。未保存的机器人配置不自动丢弃或提交，用户须先保存或取消。AI 的运行与恢复继续由现有本机服务和执行编号负责，更新代码不调用停止或取消接口。

## 依据

- [ServiceWorkerRegistration.update](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerRegistration/update)
- [Service Worker 控制器变化事件](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/controllerchange_event)
- [Vite PWA 定期检查与网络边界](https://vite-pwa-org.netlify.app/guide/periodic-sw-updates)
- [Vite PWA 更新提示与离线缓存](https://vite-pwa-org.netlify.app/guide/prompt-for-update)
