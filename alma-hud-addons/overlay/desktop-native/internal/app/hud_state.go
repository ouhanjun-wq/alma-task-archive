package app

import (
	"net/url"
	"sync"

	"github.com/egoist/mygo"

	"github.com/yetone/alma/desktop-native/internal/hud"
)

const hudRoute = "/hud"

type hudAppState struct {
	mgr     *hud.Manager
	edgeWin *mygo.Window
	miniWin *mygo.Window
	pageWeb *mygo.WebView
	pageURL string

	chatOpen       bool
	consoleURL     string
	consoleChecked bool
	consoleLoading bool
	consoleFailed  bool
	closed         bool
	edgeShown      bool
	miniShown      bool
}

var (
	hudStatesMu sync.Mutex
	hudStates   = map[*App]*hudAppState{}
)

func (a *App) hudState() *hudAppState {
	hudStatesMu.Lock()
	defer hudStatesMu.Unlock()
	st := hudStates[a]
	if st == nil {
		st = &hudAppState{mgr: hud.NewManager()}
		hudStates[a] = st
	}
	return st
}

// HudInit initializes the native HUD manager and probes the local runtime.
func (a *App) HudInit() {
	st := a.hudState()
	go func() {
		st.mgr.Discover()
	}()
}

// HudClose destroys native HUD panels and releases manager handles.
func (a *App) HudClose() {
	hudStatesMu.Lock()
	st := hudStates[a]
	delete(hudStates, a)
	hudStatesMu.Unlock()
	if st == nil {
		return
	}
	st.closed = true
	if st.edgeWin != nil {
		st.edgeWin.Destroy()
		st.edgeWin = nil
	}
	if st.miniWin != nil {
		st.miniWin.Destroy()
		st.miniWin = nil
	}
	if st.pageWeb != nil {
		st.pageWeb.Destroy()
		st.pageWeb = nil
	}
	if st.mgr != nil {
		st.mgr.Close()
	}
}

func (a *App) hudURLFor(extra map[string]string) string {
	q := url.Values{}
	for k, v := range extra {
		q.Set(k, v)
	}
	return a.hudState().mgr.ConsoleURL(q)
}

// hudRefreshConsole uses the same discovery and URL builder as the
// full-page console. Keep the runtime health check off the UI thread.
func (a *App) hudRefreshConsole(st *hudAppState) {
	w := a.win
	if w == nil || st.consoleLoading || st.closed {
		return
	}
	st.consoleLoading = true
	go func() {
		target := st.mgr.ConsoleURL(url.Values{"tab": {"flow"}})
		w.Update(func() {
			if st.closed {
				return
			}
			st.consoleURL = target
			st.consoleChecked = true
			st.consoleLoading = false
			st.consoleFailed = false
		})
	}()
}
