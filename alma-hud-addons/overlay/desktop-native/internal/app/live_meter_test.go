package app

import (
	"github.com/egoist/mygo/ui"
	"testing"
)

func TestSessionMeter(t *testing.T) {
	prev := qwPlItems
	defer func() { qwPlSetStatusBar(prev) }()
	a, _ := liveApp()
	uiTest := ui.NewTester(a.View, 420, 640)
	render := func(id, text string) {
		qwPlSetStatusBar([]qwPlStatusItem{{ID: "hud-suite:meter", PluginID: "hud-suite", Text: text, ThreadID: id, Visible: true}})
		for i := 0; i < 4; i++ {
			uiTest.Frame()
			uiTest.Advance(100e6)
		}
	}
	render(a.current, "≈8,351 tok · ≈46.2 tok/s · ≈$0.01415")
	if !uiTest.HasText("46.2 tok/s") {
		t.Fatal("missing current usage", uiTest.Texts())
	}
	render(a.current, "≈8,378 tok · ≈52.9 tok/s · ≈$0.01422")
	if !uiTest.HasText("52.9 tok/s") || uiTest.HasText("46.2 tok/s") {
		t.Fatal("stale")
	}
	render("another", "other-pane")
	if uiTest.HasText("other-pane") {
		t.Fatal("wrong chat")
	}
	render("", "unbound")
	if uiTest.HasText("unbound") {
		t.Fatal("unbound")
	}
}
