# Codex-mobile 2.4.4

## 2.4.4 源码更新

- 在聊天与长 Todo 执行记录中加入右侧纵向滚动定位，内容滚动和定位条双向实时同步，移动方向一致；定位条平时隐藏，滚动期间半透明显示，停止后自动淡出。
- 增加当前会话完整记录导出至 Android 下载目录，并显示执行过程耗时。
- 保持 Android versionName 2.4.4、versionCode 12，签名沿用原升级证书。
- 回归检查：`npm run check` 通过；`npm test` 为 101 项通过、0 失败、7 项跳过；APK v2/v3 签名验证通过。

---

## 2.4.2

面向 Android ARM64 的中文 Codex 编程工作台，最低支持 Android 8.0。内置 Codex CLI 0.144.4 中文构建及 Node.js、Python、Git 和 Termux 软件包基础环境，安装后可直接使用。

## 本版变化

- 增加 Todo 执行分组：当前项默认展开，中途说明、思考、搜索、命令和文件变更按接收顺序保留；最终回复独立显示并使用正常字号和 Markdown。
- 已展开的 Todo 内容支持双击折叠，后续更新保留手动选择；普通执行过程在整轮任务结束后自动收起一次。
- 修复长内容重叠和末尾被截断的问题，完整保留超过 100,000 字符的命令输出，较短的完成快照不再覆盖更长的流式内容。
- 通知和备用胶囊显示当前 Todo 或更细的执行阶段；修复多条文本计划的增量混合，并使用计划完成后的最终内容更新状态。
- 修复短任务结束后未继续等待系统熄屏时长的自动锁屏问题。开启自动锁屏时，前台任务运行期间保持屏幕点亮；任务结束后等待剩余时间，新交互重新计时，新任务取消旧待锁请求，手动停止不触发自动锁屏。
- Android 版本号递增为 versionCode 10，继续使用原签名覆盖更新。

## 下载与安装

发布附件：

- `Codex-mobile-2.4.2.apk`：Android ARM64 安装包，约 211 MiB。
- `Codex-mobile-2.4.2-source.zip`：应用集成源码、构建脚本、运行时清单和第三方许可。
- `Codex-mobile-2.4.2-SHA256.txt`：安装包与源码包的 SHA-256 校验值。

本版包名 `app.codex.termux`，versionCode 为 10，与 v2.4.1 使用同一调试签名，可直接覆盖安装。源码不包含签名私钥；自行构建默认生成新签名，不能据此覆盖已安装的原签名版本。

## 验证与适用范围

本次回归 `npm test` 为 **100 项通过、0 失败、7 项跳过**；JavaScript 语法检查、17 组 Java 屏幕策略检查、6 组原生通知检查及 APK v2/v3 签名验证均通过。跳过项需可选的隔离运行时/软件包测试环境。具体命令与测试范围见 [VALIDATION.md](https://github.com/ZHAOZ1491/Codex-mobile/blob/v2.4.2/VALIDATION.md)。

仅通过实时通知发送的结构化计划尚未单独持久化，重启后可能恢复为普通执行记录。实际 WebView 滚动与触摸双击、系统锁屏、安装后首次解压及后台运行仍需实机验证；系统原生胶囊的显示由系统版本、厂商准入与用户授权共同决定。

应用集成源码采用 [Apache-2.0](https://github.com/ZHAOZ1491/Codex-mobile/blob/v2.4.2/LICENSE)。内置组件保留各自许可和来源，详见 [THIRD_PARTY_NOTICES.md](https://github.com/ZHAOZ1491/Codex-mobile/blob/v2.4.2/THIRD_PARTY_NOTICES.md)。本项目为社区集成应用，非 OpenAI 官方客户端。
