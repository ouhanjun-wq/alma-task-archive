package app

import (
	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/yetone/alma/desktop-native/internal/theme"
)

var hudIconSVG = lucide(`<circle cx="6" cy="7" r="2.6"/><circle cx="18" cy="7" r="2.6"/><circle cx="12" cy="17.5" r="2.6"/><path d="M8.6 7h6.8M7.3 9.3l3.4 6M16.7 9.3l-3.4 6"/>`)

// hudSidebarEntry renders a compact entry to the unified /hud workspace right
// beneath Alma's mode toggle without altering sidebar structure.
func (a *App) hudSidebarEntry(c *ui.Context, p *theme.Palette) {
	active := a.cvRoute() == hudRoute
	// A pointer press must leave the composer focused until navigation records
	// its selection. The button is still reachable by keyboard.
	b := ui.ButtonBase(c.Key("hud-nav-btn")).KeepFocus().
		FillWidth().Height(28).Margin(2, 8, 2, 8).Padding(0, 8, 0, 8).
		Radius(8).Gap(6).AlignItems(ui.Center).
		Label("HUD 工作台")
	if active {
		b.Background(p.Accent)
	} else if b.Hovered() {
		b.Background(p.Muted)
	}
	fg := p.MutedForeground
	if active || b.Hovered() {
		fg = p.Foreground
	}
	b.Children(func() {
		ui.Icon(c, hudIconSVG).Size(13, 13).TextColor(fg)
		ui.Text(c, "HUD 工作台").FontSize(textSm).LineHeight(lhSm).TextColor(fg)
		ui.Spacer(c)
		st := a.hudState().mgr.Status()
		dot := p.MutedForeground.Alpha(0.5)
		if st.Connected {
			dot = ui.RGB(31, 122, 82)
		}
		ui.Box(c).Size(6, 6).Radius(3).Background(dot)
	})
	if b.Clicked() {
		a.navigate(hudRoute)
	}
	if a.hudChatPanelSupported() {
		enabled := a.hudChatPanelAvailable()
		st := a.hudState()
		label := "显示 HUD 聊天侧栏"
		if !enabled {
			label = "HUD 聊天侧栏"
		} else if st.chatOpen {
			label = "关闭 HUD 聊天侧栏"
		}
		toggle := ui.ButtonBase(c.Key("hud-chat-toggle")).KeepFocus().
			FillWidth().Height(28).Margin(2, 8, 2, 8).Padding(0, 8, 0, 8).
			Radius(8).AlignItems(ui.Center).Label(label).Disabled(!enabled)
		if enabled && (toggle.Hovered() || st.chatOpen) {
			toggle.Background(p.Muted)
		}
		fg := p.Foreground
		if !enabled {
			fg = p.MutedForeground
		}
		toggle.Children(func() {
			ui.Text(c, label).FontSize(textSm).LineHeight(lhSm).TextColor(fg)
		})
		if toggle.Clicked() {
			st.chatOpen = !st.chatOpen
		}
	}
}

// hudPage renders the top-level full-width unified /hud workspace route.
func (a *App) hudPage(c *ui.Context, p *theme.Palette) {
	st := a.hudState()
	ui.Column(c.Key("hud-page")).Grow(1).FillWidth().MinHeight(0).Background(p.Background).Children(func() {
		ui.Row(c.Key("hud-page-bar")).Height(40).FillWidth().Padding(0, 12, 0, 12).Gap(8).
			AlignItems(ui.Center).BorderWidth(0, 0, 1, 0).BorderColor(p.Border).Children(func() {
			a.cvPageBack(c, p)
			ui.Icon(c, hudIconSVG).Size(14, 14).TextColor(p.Foreground)
			ui.Text(c, "Alma × HUD 统一工作台").FontSize(textSm).LineHeight(lhSm).TextColor(p.Foreground)
			ui.Spacer(c)
			edgeBtn := ui.ButtonBase(c.Key("hud-edge-toggle")).Padding(3, 8, 3, 8).Radius(6).
				Background(p.Muted).Label("边缘 HUD")
			edgeBtn.Children(func() {
				lbl := "边缘 HUD"
				if st.edgeShown {
					lbl = "隐藏边缘"
				}
				ui.Text(c, lbl).FontSize(textXs).LineHeight(lhXs).TextColor(p.Foreground)
			})
			if edgeBtn.Clicked() {
				a.hudToggleEdge()
			}
			miniBtn := ui.ButtonBase(c.Key("hud-mini-toggle")).Padding(3, 8, 3, 8).Radius(6).
				Background(p.Muted).Label("迷你会话")
			miniBtn.Children(func() {
				lbl := "迷你会话"
				if st.miniShown {
					lbl = "关闭迷你"
				}
				ui.Text(c, lbl).FontSize(textXs).LineHeight(lhXs).TextColor(p.Foreground)
			})
			if miniBtn.Clicked() {
				a.hudToggleMini()
			}
		})

		a.hudConsole(c, p, st)
	})
}

const (
	hudChatWidth    = 324
	hudMinChatWidth = 560
)

func (a *App) hudChatPanelSupported() bool {
	return !webBuild && a.rc.parent == nil && !a.qwQuickChat()
}

func (a *App) hudChatPanelAvailable() bool {
	return a.hudChatPanelSupported() && a.current != "" &&
		a.backendErr == "" && !a.bkStuck() && !a.bpFocusActive()
}

func (a *App) hudChatPanelWidth(available float32) float32 {
	if available >= hudChatWidth+hudMinChatWidth && a.hudChatPanelAvailable() && a.hudState().chatOpen {
		return hudChatWidth
	}
	return 0
}

func (a *App) hudChatPanel(c *ui.Context, p *theme.Palette) {
	if a.pc.hudWidth == 0 || !a.hudChatPanelAvailable() {
		return
	}
	st := a.hudState()
	ui.Column(c.Key("hud-chat-panel")).Width(a.pc.hudWidth).Shrink(0).MinHeight(0).
		Clip().Background(p.Background).BorderWidth(0, 0, 0, 1).BorderColor(p.Border).
		Children(func() {
			ui.Row(c.Key("hud-chat-header")).Height(40).Shrink(0).Padding(0, 10).Gap(6).
				AlignItems(ui.Center).BorderWidth(0, 0, 1, 0).BorderColor(p.Border).Children(func() {
				ui.Text(c, "HUD 协作").FontSize(textSm).FontWeight(600).TextColor(p.Foreground)
				ui.Spacer(c)
				if hudConsoleButton(c.Key("full"), p, "工作台全页").Clicked() {
					a.navigate(hudRoute)
				}
				if hudConsoleButton(c.Key("collapse"), p, "收起协作面板").Clicked() {
					st.chatOpen = false
				}
			})
			a.hudConsole(c, p, st)
		})
}

func hudConsoleButton(c *ui.Context, p *theme.Palette, label string) ui.Element {
	button := ui.ButtonBase(c).KeepFocus().Padding(4, 7).Radius(6).Label(label)
	if button.Hovered() {
		button.Background(p.Muted)
	}
	return button.Children(func() {
		ui.Text(c, label).FontSize(textXs).LineHeight(lhXs).TextColor(p.Foreground)
	})
}

// The full page and chat panel are mutually exclusive placements of the
// same native WebView. Removing its placement hides it and retains the page.
func (a *App) hudConsole(c *ui.Context, p *theme.Palette, st *hudAppState) {
	a.hudIdle(st, false, false)
	if !st.consoleChecked {
		a.hudRefreshConsole(st)
	}
	if st.consoleURL != "" && a.win != nil && !st.consoleFailed {
		if st.pageWeb == nil {
			v, err := a.win.NewWebView(mygo.WebViewOptions{Transparent: false})
			if err == nil {
				st.pageWeb = v
			} else {
				st.consoleFailed = true
			}
		}
		if st.pageWeb != nil && st.pageURL != st.consoleURL {
			if err := st.pageWeb.Page().LoadURL(st.consoleURL); err == nil {
				st.pageURL = st.consoleURL
			} else {
				st.consoleFailed = true
			}
		}
		if st.pageWeb != nil && !st.consoleFailed {
			ui.WebView(c.Key("hud-console"), st.pageWeb).Grow(1).FillWidth().MinHeight(0)
			return
		}
	}
	ui.Column(c.Key("hud-offline")).Grow(1).FillWidth().MinHeight(0).Padding(12).
		Justify(ui.Center).AlignItems(ui.Center).Gap(8).Children(func() {
		label := "HUD 实时引擎尚未连接"
		if st.consoleLoading {
			label = "正在连接 HUD…"
		} else if st.consoleFailed {
			label = "HUD 页面无法打开"
		}
		ui.Text(c, label).FontSize(textSm).LineHeight(lhSm).TextColor(p.Foreground)
		if !st.consoleLoading && hudConsoleButton(c.Key("retry"), p, "重新连接").Clicked() {
			a.hudRefreshConsole(st)
		}
	})
}
