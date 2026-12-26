//go:build darwin

package hud

import (
	"github.com/ebitengine/purego/objc"
	"github.com/egoist/mygo"
)

const (
	// NSStatusWindowLevel keeps the edge HUD strip above normal app windows.
	nsStatusWindowLevel = 25
	// kCGDesktopIconWindowLevel + 2 keeps the mini chat floating over desktop widgets.
	miniDesktopLevel = -2147483623 + 2

	// NSWindowCollectionBehavior flags (pure AppKit constants).
	collectionCanJoinAllSpaces = 1 << 0
	collectionStationary       = 1 << 4
	collectionIgnoresCycle     = 1 << 6
)

// ConfigureEdgePanel elevates a mygo Panel to NSStatusWindowLevel without
// stealing focus or switching Spaces, keeping it alive while inactive.
func ConfigureEdgePanel(w *mygo.Window) {
	if w == nil {
		return
	}
	h := w.NativeHandle()
	if h == 0 {
		return
	}
	mygo.RunOnMain(func() {
		id := objc.ID(h)
		id.Send(objc.RegisterName("setLevel:"), nsStatusWindowLevel)
		id.Send(objc.RegisterName("setCollectionBehavior:"), collectionCanJoinAllSpaces|collectionStationary|collectionIgnoresCycle)
		id.Send(objc.RegisterName("setHidesOnDeactivate:"), false)
		id.Send(objc.RegisterName("setBecomesKeyOnlyIfNeeded:"), true)
	})
}

// ConfigureMiniPanel places the mini chat panel above desktop icons across
// all Spaces without stealing active focus.
func ConfigureMiniPanel(w *mygo.Window) {
	if w == nil {
		return
	}
	h := w.NativeHandle()
	if h == 0 {
		return
	}
	mygo.RunOnMain(func() {
		id := objc.ID(h)
		id.Send(objc.RegisterName("setLevel:"), miniDesktopLevel)
		id.Send(objc.RegisterName("setCollectionBehavior:"), collectionCanJoinAllSpaces|collectionStationary|collectionIgnoresCycle)
		id.Send(objc.RegisterName("setHidesOnDeactivate:"), false)
		id.Send(objc.RegisterName("setBecomesKeyOnlyIfNeeded:"), true)
	})
}

// QuerySystemPowerAndMotion probes accessibilityReduceMotion on macOS.
func QuerySystemPowerAndMotion() PowerState {
	reduce := false
	mygo.RunOnMain(func() {
		ws := objc.ID(objc.GetClass("NSWorkspace")).Send(objc.RegisterName("sharedWorkspace"))
		if ws != 0 {
			reduce = ws.Send(objc.RegisterName("accessibilityDisplayShouldReduceMotion")) != 0
		}
	})
	return PowerState{
		OnAC:          true,
		ReduceMotion:  reduce,
		EnhancedReady: !reduce,
	}
}
