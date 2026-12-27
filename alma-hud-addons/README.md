# Alma Studio · F521 Part B 与 HUD 工作台

**1.3.0 · Apple Silicon Mac · 本地源码安装**

基于 [yetone/alma 0.4.3045](https://github.com/yetone/alma/tree/35083d67fe34d9ebcef2f5e641c583896340c670)，包含 F521 Inline Part B、Alma HUD Trinity 工作台 3.6.0、会话簿和迷你阅读窗。安装器从公开提交重建完整宿主，不需要预装 Alma、Agent HUD 或作者的任何文件。

## 快速安装

建议 macOS 14 以上、Apple Silicon，预留 15 GB 空间。先安装 Apple Command Line Tools，已安装则跳过。

```sh
xcode-select --install
```

有 Homebrew 时可以用下面的命令准备工具。Bun 也可通过其官方安装方式取得。需要 Node 22 和 Go 1.27.3 以上兼容版。pnpm 必须能根据项目声明切换到 10.14.0。

```sh
brew install node@22 go pnpm
brew install oven-sh/bun/bun
export PATH="$(brew --prefix node@22)/bin:$PATH"
git clone --single-branch --branch project/alma-hud-addons https://github.com/ouhanjun-wq/alma-task-archive.git alma-studio-src
cd alma-studio-src/alma-hud-addons
shasum -a 256 -c SHA256SUMS
/usr/bin/python3 -IB tools/setup.py install
```

如果已经下载 ZIP，解压后在其中的 **alma-hud-addons** 目录执行最后两行即可。校验失败时请停止。安装器生成独立目录，遇到已有安装会停止。不会自动打开窗口或配置模型。

## 首次打开

先确认本机 23001 端口空闲。不要与另一份 Alma 同时启动。

```sh
open "$HOME/Applications/AlmaStudio/Alma Studio.app"
```

在原生工具栏打开 HUD 工作台，通过「会话」查看本地会话簿。新配置没有历史记录。在自己的工作区建立普通会话后刷新即可。通过工作台阅读器按钮切换独立迷你窗。无需为了查看 HUD 授予录屏权限。使用模型之前，请自行配置服务商并确认费用。

## 自检与回退

在本页所在的源码目录运行。回退前请保存工作并正常退出这份 Alma Studio。

```sh
/usr/bin/python3 -IB tools/setup.py check
bash tests/release.sh
# 确认要移出安装目录时才执行下一行
/usr/bin/python3 -IB tools/setup.py rollback
```

[环境、安装、权限与恢复](docs/install.md) · [版本差异、来源和许可](docs/upstream.md) · [重建清单](manifest.json) · [校验值](SHA256SUMS)

本版本采用本地编译与临时签名。桌面包没有开发者公证。独立阅读器是公开替代实现，与私人版的样式、跨应用索引和批注协作能力有差异。实际测试范围见安装说明。

## 1.2.0 · 协作视图

- 聊天底栏显示模型、运行数与待核状态。悬停查看简表，点击展开原有扇形面板。前 20 名成员可单独定位，更多成员保留工作台总览入口。
- 思维流支持悬停、键盘焦点、单击锁定、双击或 Command + Enter 返回会话。方向键沿关系移动，Esc 退出，画布触控板平移与缩放保留。箭头路径和形状沿用原版。
- 点击最新事件定位时间树。送达、接单、执行、回稿与验收分别使用已有证据，回信不会自动标为验收。时间树折叠时显示分组摘要，阅读历史时可以选择是否跳转到新进展。回放支持暂停与拖动。
- 设置中增加暮色、空闲光点和默认关闭的提示音。增强动效只在插电且窗口活跃时运行，电池、系统减少动态效果或手动静态模式优先。主窗与迷你窗在同一浏览器上下文中可选择跟随定位。
- 从旧版迁移请先退出旧应用，保留旧目录与个人资料，用原版回退命令移出旧版后再安装。不要覆盖已有 saved 目录。新增交互测试见 tests/studio-test.cjs。

## 1.3.0 · 任务定位

沿用现有配色。工作台内按 ⌘ K 搜功能、成员和任务，方向键选择、回车定位，星标置顶，⌥ 1 至 6 切换六个页面。顶部按钮也可打开目录。思维流增加星轨布局，原有两种布局及箭头仍可用。选择节点后可查看交接关系、切回会话或时间树。切换布局分别记住视口。

聊天底栏的目录按钮按每六轮排列章节，展开可跳转原文和已加载的显式文件卡片。返回键回到之前的轮次。拖出模型胶囊可打开迷你窗，拖回胶囊附近可收起，靠近主窗口两侧可吸附。未提供模型调用、验收或文件校验记录时不补造状态。已关闭的增强动效保持关闭，电池优先使用静态反馈。

测试为合成数据和本机隔离服务，未覆盖真实多屏拖动、长期功耗、全部系统版本及在线模型。用旧版脚本回退旧安装后再安装本版，先备份资料。
