# 来源与版本边界

## 对照依据

- 作者仓库为 [yetone/alma](https://github.com/yetone/alma)。工作基线为 [0.4.3045 · 35083d6](https://github.com/yetone/alma/tree/35083d67fe34d9ebcef2f5e641c583896340c670)。取自独立、干净的 Git 检出。原应用、源码树和历史没有作为仓库内容打包。
- 2026-12-26 澳门时间核对的 [main · 0.4.3097](https://github.com/yetone/alma/tree/72061c9735cc9232b31fdd0cdaac9d29c5b2d375) 比工作基线多 362 次提交。对照期间只读取其文件和 Git 对象，没有执行新拉取的代码。main 会变化，本表仅适用于所列提交。
- 已有能力包括 Alma 原生 UI、原阅读与经典样式、字体选择、插件面板、工具栏、流式消息、会话用量、原生 Lead 和 Go/Node 服务、军团基础功能。原作者和上游贡献者保留署名。上游后续也更新了 Lead、用量弹窗和输入区。
- 增量包括书页与暖纸配色、窄窗和输入区调整、状态栏及宿主活动会话数字衔接、来源浮窗过期引用修复、HUD 原生入口和本机发现、目标工作簿与协作、隐私及去重检查、计量校正、DeepSeek 窗口均速和回归测试。实际编译用的两个测量覆盖文件已折入对应原生补丁。原源码树和实装副本有差异时以运行构建输入为准。
- 工作台沿用插件清单中的 **Alma HUD Trinity** 署名。Agent HUD、HUDChat 与 QuorumHUD 为独立项目，不能将其已有能力归为本仓库原创。Agent HUD 的 MCP、exchange 及本机统计是外部接口。HUDChat 的阅读、群聊和迷你窗是本地依赖。QuorumHUD 源码未并入。
- 核对宿主实际安装的 vendor_hudchat 39 个文件，38 个与 HUDChat 的常规源码、Identity、MiniChat 相应输入一致。独立改动 Panel.swift 通过补丁表达。另对照阅读器资源与本地构建，保留 chat.js 补丁与阅读器包配置。通过清单从本机选择资源和组装，无需将整个依赖提交。HUDReader.app 的签名、二进制、图标不随源码分发。
- 上游许可见 [Alma MIT](../LICENSES/Alma-MIT.txt)，随附 MyGo 改动见 [MyGo MIT](../LICENSES/MyGo-MIT.txt)。保留原版权声明。独立定制部分仅作私有使用，未额外授予公开再分发许可。外部依赖、标识、模型图标和字体仍按各自权利与许可处理。

## 主线差异

65 个路径包括桌面 46 个、Node 11 个和 Go 服务 8 个。40 份逐文件补丁采用两行上下文，25 个新增文件通过 overlay 提供。19 个原文件与主线相同，18 个虽已变化但逐个检查补丁可应用，另 3 个不能直接应用。新增路径在该主线未发现重名。机械检查不保证全套主线能编译或行为兼容。

迁移时首先逐段处理 composer.go 的输入控件及状态栏、composer_state.go 的输入状态和 service.go 的 Lead 生命周期。随后复核其余变化文件的行为、主线新依赖和测试。没有自动覆盖主线文件。

## 文件级对照

| 相对 Alma 仓库的路径 | 交付形式 | 对比指定 main |
|---|---|---|
| `desktop-native/internal/app/ccw_chatwidth.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/ccw_chatwidth_test.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/chatview_date.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/chatview_route.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/composer.go` | 补丁 | 需人工合并 |
| `desktop-native/internal/app/composer_state.go` | 补丁 | 需人工合并 |
| `desktop-native/internal/app/f521_fixture.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/folio_test.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/gd1_launch.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/hud_edge.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/hud_mini.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/hud_page.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/hud_state.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/hud_working_test.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/lg_barracks.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/lg_duties.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/lg_page.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/live_meter_test.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/mainpane.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/menus_tray.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/messages_edit.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/messages_markdown.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/messages_row.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/msg_classic_prose.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/mz_user.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/pane_chrome.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/qw_pl_statusbar.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/r417_test.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/settings_ui.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/settings_ui_apply.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/sidebar.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/src_overlays.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/src_overlays_test.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/app/ux21_focusback_test.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/ux21_rowfocus.go` | 补丁 | 上游相同 |
| `desktop-native/internal/app/view.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/internal/app/w5_codeblock.go` | 补丁 | 上游相同 |
| `desktop-native/internal/hud/hud.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/hud/hud_test.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/hud/macos_darwin.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/hud/macos_other.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/hud/security.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/hud/takeover.go` | 新增源码 | 新增，无重名 |
| `desktop-native/internal/hud/types.go` | 新增源码 | 新增，无重名 |
| `desktop-native/main.go` | 补丁 | 上游变化，单项可应用 |
| `desktop-native/third_party/mygo/internal/darwin/app.go` | 补丁 | 上游相同 |
| `electron/chat-turn-context.ts` | 补丁 | 上游变化，单项可应用 |
| `electron/lead/lead.ts` | 补丁 | 上游变化，单项可应用 |
| `electron/plugins/context.ts` | 补丁 | 上游相同 |
| `electron/plugins/hooks.ts` | 补丁 | 上游相同 |
| `electron/plugins/hudLeadSnapshot.ts` | 新增源码 | 新增，无重名 |
| `electron/plugins/hudLiveUsage.ts` | 新增源码 | 新增，无重名 |
| `electron/plugins/isolation.ts` | 补丁 | 上游相同 |
| `electron/plugins/pluginManager.ts` | 补丁 | 上游变化，单项可应用 |
| `electron/plugins/user-commit.test.ts` | 新增源码 | 新增，无重名 |
| `electron/plugins/user-commit.ts` | 新增源码 | 新增，无重名 |
| `electron/server.ts` | 补丁 | 上游变化，单项可应用 |
| `server-go/internal/lead/budget.go` | 新增源码 | 新增，无重名 |
| `server-go/internal/lead/service.go` | 补丁 | 需人工合并 |
| `server-go/internal/server/g159_leadgo.go` | 补丁 | 上游变化，单项可应用 |
| `server-go/internal/server/threadsend.go` | 补丁 | 上游相同 |
| `server-go/internal/threads/localhub.go` | 补丁 | 上游变化，单项可应用 |
| `server-go/internal/threads/user_commit.go` | 新增源码 | 新增，无重名 |
| `server-go/internal/threads/user_commit_test.go` | 新增源码 | 新增，无重名 |
| `server-go/internal/threads/ws.go` | 补丁 | 上游变化，单项可应用 |
