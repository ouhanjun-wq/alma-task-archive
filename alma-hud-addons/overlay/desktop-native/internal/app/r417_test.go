package app

import (
	"encoding/json"
	"fmt"
	"github.com/egoist/mygo/ui"
	"image/png"
	"os"
	"strings"
	"testing"
)

func TestR417(t *testing.T) {
	prev := qwPlItems
	defer func() { qwPlSetStatusBar(prev) }()
	var report struct {
		Frames []struct {
			Chat, Text, WebTotal, WebRate string
			Visible                       bool
		}
	}
	raw, err := os.ReadFile(os.Getenv("F") + "/meter.json")
	if err != nil {
		t.Fatal(err)
	}
	if json.Unmarshal(raw, &report) != nil || len(report.Frames) < 10 {
		t.Fatal("missing data")
	}
	for _, width := range []int{324, 390, 460, 1280} {
		a, _ := liveApp()
		a.defaultModel = "p:m"
		a.settingsTree = map[string]any{"ui": map[string]any{"replyStyle": "folio", "fontFamily": "Charter"}}
		tt := ui.NewTester(a.View, width, 900)
		render := func(txt string, visible bool) {
			qwPlSetStatusBar([]qwPlStatusItem{{ID: "hud-suite:meter", PluginID: "hud-suite", Text: txt, ThreadID: a.current, Visible: visible, Command: "hud-suite.showMeter"}})
			for i := 0; i < 4; i++ {
				tt.Frame()
				tt.Advance(60e6)
			}
		}
		snap := func(tag string) {
			f, err := os.Create(fmt.Sprintf("%s/reader-%d-%s.png", os.Getenv("SHOTS"), width, tag))
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			png.Encode(f, tt.Image())
		}
		render("", false)
		r, ok := tt.Find("Attach files")
		if !ok {
			t.Errorf("%d attach missing", width)
			continue
		}
		tt.ClickAt(r.X+40, r.Y-30)
		tt.Frame()
		tt.Type("核对版本甲")
		tt.Key(ui.Shift, ui.KeyLeft)
		tt.Frame()
		focus := a.cv.composerFocus
		if !focus.focused || focus.anchor == focus.caret {
			t.Errorf("%d initial focus %v", width, focus)
		}
		n := 0
		var lo, hi float32 = 9999, 0
		for _, x := range report.Frames {
			if x.Chat != "a" {
				continue
			}
			render(x.Text, x.Visible)
			if a.cv.composerFocus != focus || a.draft[a.current] != "核对版本甲" {
				t.Errorf("changed focus %v", a.cv.composerFocus)
			}
			m, ok := tt.Find(x.Text)
			if !ok || !tt.HasText(x.WebTotal+" tok ") || !tt.HasText("tok/s") {
				t.Errorf("absent %d %v %s", width, ok, x.Text)
			}
			if m.Y < lo {
				lo = m.Y
			}
			if m.Y > hi {
				hi = m.Y
			}
			n++
			if strings.Contains(x.Text, "17 tok/s") {
				snap("measured")
			}
		}
		tt.Type("乙")
		tt.Frame()
		if a.draft[a.current] != "核对版本乙" {
			t.Errorf("selection lost %d", width)
		}
		tt.Compose("zhong", 5)
		tt.Frame()
		render("≈123,456,789 tok · ≈1234.5 tok/s", true)
		snap("long")
		tt.Key(0, ui.KeyEnter)
		tt.Frame()
		if a.draft[a.current] != "核对版本乙zhong" {
			t.Errorf("composition lost %d %q", width, a.draft[a.current])
		}
		render("", false)
		if tt.HasText("tok/s") {
			t.Errorf("not cleared")
		}
		if n < 5 || hi-lo > 0.5 {
			t.Errorf("unstable meter %d %.2f", n, hi-lo)
		}
		t.Logf("width=%d frames=%d meterY=%.1f..%.1f", width, n, lo, hi)
		a.Close()
	}
}
