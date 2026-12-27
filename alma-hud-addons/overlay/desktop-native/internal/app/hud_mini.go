package app

import (
	"github.com/egoist/mygo"
	"time"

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
		StateKey:        "hud-mini-studio",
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
	// Snap on release, never while the user is still dragging.
	var settle *time.Timer
	win.OnMove(func() {
		if settle != nil {
			settle.Stop()
		}
		settle = time.AfterFunc(300*time.Millisecond, func() {
			mygo.RunOnMain(func() {
				if st.closed || !st.miniShown || win.IsDestroyed() || a.win == nil || a.win.IsDestroyed() {
					return
				}
				m, r := a.win.Bounds(), win.Bounds()
				if r.Y >= m.Y+m.Height || r.Y+r.Height <= m.Y {
					return
				}
				content := a.win.ContentBounds()
				if st.dockY > 0 && absStudio(r.X+r.Width/2-content.X-st.dockX) < 70 && absStudio(r.Y+18-content.Y-st.dockY) < 27 {
					win.Hide()
					st.miniShown = false
					return
				}
				next := r.X
				if absStudio(r.X-m.X-m.Width) <= 18 {
					next = m.X + m.Width
				}
				if absStudio(r.X+r.Width-m.X) <= 18 {
					next = m.X - r.Width
				}
				area := mygo.Screen.DisplayMatching(r).WorkArea
				if next != r.X && next >= area.X && next+r.Width <= area.X+area.Width {
					win.SetPosition(next, r.Y)
				}
			})
		})
	})
	_ = win.Page().LoadURL(u)
	win.ShowInactive()
	st.miniWin = win
	st.miniShown = true
}

func absStudio(i int) int {
	if i < 0 {
		return -i
	}
	return i
}
