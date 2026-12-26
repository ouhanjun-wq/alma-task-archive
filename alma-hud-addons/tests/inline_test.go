package app

import (
	"fmt"
	"github.com/egoist/mygo/ui"
	"github.com/yetone/alma/desktop-native/internal/api"
	"github.com/yetone/alma/desktop-native/internal/i18n"
	"image/png"
	"os"
	"testing"
)

func TestInlineHUD(t *testing.T) {
	defer i18n.SetLanguage(i18n.Language())
	i18n.SetLanguage("zh-CN")
	prev := qwPlItems
	defer qwPlSetStatusBar(prev)
	for _, width := range []int{324, 390, 460, 650, 740, 840, 960, 1280} {
		for _, dark := range []bool{false, true} {
			a, ts := liveApp()
			defer a.Close()
			a.cmpInit()
			a.cmp.models = []api.CmpModel{{ProviderID: "p", ID: "m", Name: "Synthetic Model", ProviderType: "openai", Capabilities: api.CmpCaps{Reasoning: true, FunctionCalling: true}}}
			a.defaultModel = "p:m"
			ts.data.Model = "p:m"
			a.handleEvent(ev("message_added", mustMsg("u1", "user", "合成样例", 0)))
			a.ctxUsage = map[string]*api.ContextUsage{a.current: &api.ContextUsage{}}
			items := []qwPlStatusItem{
				{ID: "hud-suite:working", PluginID: "hud-suite", Text: "运行中", Tooltip: "Codex", ThreadID: a.current, Visible: true},
				{ID: "hud-suite:button:toggle-hud", PluginID: "hud-suite", Button: true, Icon: "<svg viewBox=\"0 0 24 24\"><path d=\"M4 4L20 4L12 20Z\"/></svg>", Visible: true},
				{ID: "token-counter:token-counter", PluginID: "token-counter", Text: "2.35M · — tok/s", Visible: true, Alignment: "right"},
				{ID: "hud-suite:meter", PluginID: "hud-suite", Text: "≈2,345,678 tok · 通道均 31.7 tok/s", ThreadID: a.current, Visible: true, Alignment: "right", Command: "hud-suite.showMeter"}}
			qwPlSetStatusBar(items)
			tt := ui.NewTester(a.View, width, 480)
			tt.SetDark(dark)
			for i := 0; i < 18; i++ {
				tt.Frame()
				tt.Advance(80e6)
			}
			r, found := tt.Find(items[3].Text)
			b, _ := tt.Find("Med")
			if !found || r.X+r.W > float32(width) || r.H > 29.3 || r.Y > b.Y+b.H || r.Y+r.H < b.Y {
				t.Fatal("meter geometry", width, r, b)
			}
			f, err := os.Create(fmt.Sprintf("%s/%d-%t.png", os.Getenv("SHOTS"), width, dark))
			if err != nil {
				t.Fatal(err)
			}
			if err = png.Encode(f, tt.Image()); err != nil {
				t.Fatal(err)
			}
			f.Close()
			{
				if !tt.HasText("31.7 tok/s") || tt.HasText("— tok/s") || !tt.HasText("通道均") {
					t.Error("wrong inline meter", width)
				}
				items[3].ThreadID = "wrong"
				qwPlSetStatusBar(items)
				for i := 0; i < 4; i++ {
					tt.Frame()
				}
				if tt.HasText("tok/s") {
					t.Fatal("foreign")
				}
			}
		}
	}
}
