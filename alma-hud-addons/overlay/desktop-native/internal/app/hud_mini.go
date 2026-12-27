package app

import (
	"github.com/egoist/mygo"

	"github.com/yetone/alma/desktop-native/internal/hud"
)

// hudToggleMini opens or hides the non-activating desktop mini-chat panel
// sharing the exact same web frontend (?mini=1) without MiniChat/prepare.py.
func (a *App) hudToggleMini() {
	st := a.hudState()
	if st.miniWin != nil {
		if st.miniShown {
			st.miniWin.Hide()
			st.miniShown = false
		} else {
			st.miniWin.ShowInactive()
			st.miniShown = true
		}
		return
	}
	u := a.hudURLFor(map[string]string{"mini": "1", "tab": "sessions"})
	if u == "" {
		a.showToast("HUD 实时插件尚未就绪，请先启用 hud-suite")
		return
	}
	win := mygo.NewWindow(mygo.WindowOptions{
		Title:           "HUD 迷你会话",
		Width:           604,
		Height:          440,
		MinWidth:        420,
		MinHeight:       300,
		Panel:           true,
		TitleBarStyle:   mygo.TitleBarHidden,
		Vibrancy:        mygo.VibrancyHUD,
		BackgroundColor: "transparent",
	})
	hud.ConfigureMiniPanel(win)
	_ = win.Page().LoadURL(u)
	win.ShowInactive()
	st.miniWin = win
	st.miniShown = true
}
