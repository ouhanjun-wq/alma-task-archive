package app

import (
	"github.com/egoist/mygo"

	"github.com/yetone/alma/desktop-native/internal/hud"
)

// hudToggleEdge opens or hides the non-activating right-edge HUD panel
// (NSStatusWindowLevel) serving the unified 5-quota & live status view.
func (a *App) hudToggleEdge() {
	st := a.hudState()
	if st.edgeWin != nil {
		if st.edgeShown {
			st.edgeWin.Hide()
			st.edgeShown = false
			a.hudIdle(st, true, true)
		} else {
			a.hudIdle(st, true, false)
			st.edgeWin.ShowInactive()
			st.edgeShown = true
		}
		return
	}
	u := a.hudURLFor(map[string]string{"edge": "1", "tab": "quota"})
	if u == "" {
		a.showToast("HUD 实时插件尚未就绪，请先启用 hud-suite")
		return
	}
	win := mygo.NewWindow(mygo.WindowOptions{
		Title:           "Alma Edge HUD",
		Width:           540,
		Height:          680,
		MinWidth:        380,
		MinHeight:       420,
		Panel:           true,
		AlwaysOnTop:     true,
		TitleBarStyle:   mygo.TitleBarHidden,
		BackgroundColor: "light-dark(#f7f3ea, #1c1a17)",
	})
	hud.ConfigureEdgePanel(win)
	_ = win.Page().LoadURL(u)
	win.ShowInactive()
	st.edgeWin = win
	st.edgeShown = true
}
