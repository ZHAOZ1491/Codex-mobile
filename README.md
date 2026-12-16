# Codex-mobile 2.5.8

面向 Android ARM64 的独立 Codex 工作台。APK 内置 Node.js、Codex、Bash、Git、Python、ripgrep、PRoot 与 Termux 软件包环境，安装后无需外部 Termux。

- 包名：`app.codex.termux`
- 最低系统：Android 8.0
- 架构：`arm64-v8a`
- 核心：Codex `0.144.4-zh.1`
- 许可：Apache-2.0
- 集成与发布：**ZHAOZ1491**。社区集成应用，不是 OpenAI 官方客户端。

## 下载与使用

最新发行版：[Codex-mobile 2.5.8](https://github.com/ZHAOZ1491/Codex-mobile/releases/tag/v2.5.8)

APK 约 219 MB。

1. 安装 APK 并打开。首次启动会解压运行环境，建议至少保留 2 GB 空间。
2. 在「设置 → 模型接口」填写 API 地址、Key 和模型，或登录 OpenAI 账号。
3. 选择项目目录，在工作台发送任务；需要完整交互时打开「终端」。
4. 缺少编译器或依赖时，可直接在 App 内使用 `pkg`、APT、npm 或 pip 安装，数据会跨会话保留。

内置环境受 Android 权限和后台进程管理限制，不是完整 Linux 发行版。卸载 App 会删除其私有数据。

## 功能

- 真实 Codex `app-server` 聊天、流式输出、工具执行、审批、图片和多文件输入。
- 会话恢复、分支、归档、重命名与导出；支持多个任务并行运行。
- xterm.js 原版终端，支持 PTY、方向键、Tab、Esc、Ctrl-C 和多终端。
- 项目文件浏览、上传、下载、文本编辑与最近生成文件。
- 持久化 Termux `pkg` / APT / dpkg 软件包环境。
- 任务通知、Live Updates、悬浮进度、保持亮屏和自动锁屏选项。

## 技术栈

- Android Java：Activity、前台服务、WebView 桥接、通知与文件传输。
- WebView：HTML/CSS/JavaScript、xterm.js。
- 运行时：Node.js `v24.22.3`、Codex CLI、PRoot、Termux bootstrap 和原生 ARM64 二进制。
- 构建：Android SDK 35、aapt2、javac、D8/R8、apksigner；测试使用 Node.js test runner 与 jsdom。

## 项目结构

```text
app/src/main/java/app/codex/termux/  Android 原生层
app/src/main/assets/                 WebView 界面、桥接和终端
tools/runtime/                       运行时准备、校验与发布
tests/                               单元、协议和 UI 测试
build.sh                             直接构建 APK
runtime-manifest.json                内置运行时清单
RELEASE_NOTES.md                     版本变化
```

## 构建与测试

运行时打包需要在 Android ARM64 的 Termux 环境执行；安装后的 APK 不需要 Termux。

```sh
npm ci
npm run check
npm test
bash build.sh
```

默认输出：`build/Codex-mobile-2.5.8.apk`。

其他环境可指定 Android SDK 和 R8：

```sh
ANDROID_JAR=/path/to/android.jar \
R8_JAR_PATH=/path/to/r8.jar \
bash build.sh
```

运行时会先在 `build/embedded/` 中整理并校验二进制，然后生成 `runtime-data.zip` 和清单。强制刷新基础包可执行：

```sh
CODEX_REFRESH_BOOTSTRAP=1 node tools/runtime/prepare.cjs
```

正式版使用原升级证书签名，可覆盖安装 2.5.7。自行构建时默认使用 `build/debug.keystore`，也可通过 `CODEX_KEYSTORE`、`CODEX_KEYSTORE_ALIAS`、`CODEX_KEYSTORE_PASS`、`CODEX_KEY_PASS` 指定签名密钥；使用不同证书将无法覆盖安装。

## 安全与限制

- 本地服务仅监听 `127.0.0.1`，要求每次安装生成的随机认证密钥。
- 第三方接口 Key 保存在 App 私有目录，不写入 WebView localStorage。
- 不保证需要 root、Termux:API、外部 Android 插件、桌面 glibc 或 x86 程序的兼容性。
- 模型、Cloud、MCP 和插件功能取决于账号、网络、核心版本及对应服务。

## 相关文档

- [版本变化](RELEASE_NOTES.md)
- [构建验证](VALIDATION.md)
- [第三方声明](THIRD_PARTY_NOTICES.md)
- [Apache-2.0 许可](LICENSE)
