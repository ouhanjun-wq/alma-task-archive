# 从指定基线重建

## 环境与边界

准备 macOS 14 或更新版本的 Apple Silicon Mac、Command Line Tools、Git、Python 3.9+、Node 22、与上游锁文件匹配的 JS 依赖、Bun、Go 1.27.3 或兼容工具链。Go 原生与服务端分别使用自己的模块缓存。可选 Swift 小窗需要 Swift 编译器。请在测试账户、空白资料或专用测试机上验证，先保留旧应用、插件、启动配置及自行修改的源码副本。

所有命令在增量仓库根执行。目录示例均为并列的新目录。已有基线时可跳过克隆。不要将输出指向原仓、日常客户端、真实会话目录或已安装插件。

~~~sh
git clone --no-checkout https://github.com/yetone/alma.git ../alma-base
git -C ../alma-base checkout --detach 35083d67fe34d9ebcef2f5e641c583896340c670
shasum -a 256 -c SHA256SUMS
python3 -IB tools/rebuild.py check ../alma-base
python3 -IB tools/rebuild.py build ../alma-base --out ../alma-local
python3 -IB tools/rebuild.py verify ../alma-local
~~~

工具逐项检查提交、干净工作树、锁文件、改动前文件及新增路径冲突。输出只复制基线跟踪文件，不带 .git、原工作目录缓存或未跟踪内容。拒绝受影响文件漂移、嵌套输出及已有目标。请使用受信任的本地 checkout，避免并发改动。

## 构建与隔离自检

按基线 package.json 和 pnpm-lock.yaml 准备 ../alma-local/alma/node_modules，保持冻结锁文件。测试时使用单独的 HOME，不把依赖复制回原仓。下方模块缓存变量由使用者指向已经备好的本地目录，不能写入仓库。

~~~sh
export NATIVE_MODS="$(go env GOMODCACHE)"
export SERVER_MODS="$NATIVE_MODS"
sh tests/check.sh ../alma-local
~~~

若两套模块分别存放，请分别指定。测试在输出目录生成合成帧、暂存的原生测试程序和本机服务构建。复跑应使用新的输出目录。测试包含 UI 基准、回执、跨线程与隐身检查、HUD 接管回退、Go 服务和 Node 工具链。不会发送模型消息，也不以假数据宣称真实计费通过。桌面完整 GUI、WebKit、系统授权、在线账户、跨设备和真实派单仍需独立验收。

## 阅读器与依赖

核心插件可以单独编译。完整群聊阅读需要用户自行提供有权使用的 HUDChat 源码及对应 MiniChat 构建。Agent HUD 另外安装，按原有 MCP 与本机索引接口接入。请勿提交这些资源、原始数据库或本地配置。

~~~sh
python3 -IB tools/prepare_hud.py ../HUDChat ../hud-ready --icons ../local-avatars
~~~

工具核对依赖散列，在空白副本里应用两份适配补丁，编译 Swift HUDInbox，并组装原有阅读器资源。缺少输入或版本不匹配会停止。--icons 可省略，届时不包含原模型图标。保留本地依赖自己的 Lucide 和 marked 许可。模型外观、军团职责表、协作工具和桌面接力助手仍由本机提供。缺少它们时不保证外观、群聊、接力与额度能力完整。

## 安装与回退

1. 以受信任的本地 Alma 开发版模板打包。原生主程序从 alma/desktop-native 编译。Node 使用 alma/bin/server.mjs 和同目录 7 个 worker，按基线保留 node_modules 和原有资源，特别核对 better-sqlite3 与 Node ABI。使用原生宿主支持的 ALMA_SERVER_CMD 指向自己的 Node 22 及新入口，不同时运行第二套服务。
2. 调用 `python3 -IB tools/bundle_info.py template.plist staged.plist` 生成包外配置副本。保留已有用途说明，缺少时补充语音输入的麦克风用途说明。用正常本机流程打包、签名并检验，不能复制其他机器的签名或授予系统权限。此工具不处理证书、账号或启动路径。
3. 确认插件依赖、项目手改、草稿、在途任务与更新状态。先正常退出，分别将原应用、原宿主配置、原全局 hud-suite 目录移至保留位置。将组装好的 hud-ready 作为全局插件目录下的 hud-suite，按宿主支持的方式安装新客户端与宿主。不要运行旧宿主配新版插件。保留手选主题与字体，在界面设置的回复样式中选择书页。服务仅绑定本机，缺权限时不要放宽权限。
4. 在普通聊天核对面板、状态栏绑定、折叠时的速度显示、生成时暂估、结算回执和隐身撤销。失败时正常退出，恢复同一批备份的应用、宿主入口和插件，保留新旧数据分离，避免覆盖后来发生的编辑。原生设置仍可切回经典或阅读。此源码分发不附带无人值守切换程序。

## Inline 原生工具栏回归

使用 tests/check.sh 时会把 tests/inline_test.go 放入独立重建目录，运行 TestInlineHUD。合成会话覆盖 324、390、460、650、740、840、960、1280 点窗口及浅色与深色。检查计量落在工具栏内，保留通道均速标识，过滤旧灰色数字并防止串到其他会话。截图只在本次测试临时目录生成。

累计与速度共用原有 29.3 点高的工具栏。宽窗单行字号 11.5 点，空间不足时分为两行，每行字号 10.5 点，行高系数 1.22。极窄时左侧工具可横向滚动。点按计量仍由原插件显示详情。用于记录首次绘制状态的 recordUsage 函数随 f521_fixture.go 一同提供，不需额外的本地探针文件或 Go 构建覆盖参数。
