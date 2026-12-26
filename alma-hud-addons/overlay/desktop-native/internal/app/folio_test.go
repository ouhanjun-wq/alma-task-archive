package app

import (
	"fmt"
	"github.com/egoist/mygo/ui"
	"github.com/yetone/alma/desktop-native/internal/i18n"
	"image/png"
	"os"
	"testing"
)

func TestFolio(t *testing.T) {
	defer i18n.SetLanguage(i18n.Language())
	i18n.SetLanguage("zh-CN")
	prev := qwPlItems
	defer func() { qwPlSetStatusBar(prev) }()
	for _, width := range []int{1280, 460, 390, 324} {
		for _, dark := range []bool{false, true} {
			a, ts := liveApp()
			defer a.Close()
			prefs := map[string]any{"replyStyle": "folio", "fontFamily": "Charter"}
			a.settingsTree = map[string]any{"ui": prefs}
			a.threads[0].Title = "读懂速度曲线"
			ts.data.Thread.Title = a.threads[0].Title
			a.handleEvent(ev("message_added", mustMsg("u1", "user", "怎么判断机器人有没有减速？", 0)))
			a.handleEvent(ev("message_added", mustMsg("a1", "assistant", "看速度曲线的**斜率**。曲线往下走，说明速度的数值在变小。先看一个向前行驶的例子。\n\n## 从速度到加速度\n\n在 2 秒内，速度从 6 m/s 降到 2 m/s。用 `delta_v` 表示速度变化量。\n\n```python\nv0, v1 = 6, 2\ndelta_v = v1 - v0\na = delta_v / 2\nprint(a)  # -2.0\n```\n\n| 时间 | 速度 |\n| --- | ---: |\n| 0 s | 6 m/s |\n| 2 s | 2 m/s |\n\n> 速度和加速度方向相反，速率才会减小。\n", 1)))
			qwPlSetStatusBar([]qwPlStatusItem{{ID: "hud-suite:meter", PluginID: "hud-suite", Text: "≈8,351 tok · ≈46.2 tok/s", ThreadID: a.current, Visible: true}})
			tt := ui.NewTester(a.View, width, 960)
			tt.SetDark(dark)
			for i := 0; i < 9; i++ {
				tt.Frame()
				tt.Advance(80e6)
			}
			s := a.msgState()
			th := s.prose.Theme
			t.Logf("width=%d body=%.1f input=%.1f", width, th.FontSize, x1ComposerRect[a].H)
			if x1ComposerRect[a].H < 63 {
				t.Fatal("not enough space for two lines")
			}
			if !tt.HasText("46.2 tok/s") || th.Font != "Charter" || th.CodeFont != "Menlo" || th.FontSize != map[bool]float32{true: 16, false: 17}[width <= 520] || !tt.HasText("delta_v") {
				t.Fatalf("missing %v %v %v %v", width, th.Font, th.CodeFont, tt.Texts())
			}
			f, err := os.Create(fmt.Sprintf("%s/%d-%t.png", os.Getenv("SHOTS"), width, dark))
			if err != nil {
				t.Fatal(err)
			}
			if err = png.Encode(f, tt.Image()); err != nil {
				t.Fatal(err)
			}
			f.Close()
			prefs["replyStyle"] = "reading"
			for i := 0; i < 7; i++ {
				tt.Frame()
				tt.Advance(80e6)
			}
			prevFile, err := os.Create(fmt.Sprintf("%s/prior-%d-%t.png", os.Getenv("SHOTS"), width, dark))
			if err != nil {
				t.Fatal(err)
			}
			if err = png.Encode(prevFile, tt.Image()); err != nil {
				t.Fatal(err)
			}
			prevFile.Close()
			prefs["replyStyle"] = "folio"
			prefs["fontFamily"] = "Georgia"
			if a.msgMarkdown(a.mdPal).prose.Theme.Font != "Georgia" {
				t.Fatal("face override")
			}
			prefs["codeFontFamily"] = "Maple Mono"
			if a.msgMarkdown(a.mdPal).prose.Theme.CodeFont != "Maple Mono" {
				t.Fatal("code override")
			}
			prefs["replyStyle"] = "reading"
			if a.msgMarkdown(a.mdPal).prose.Theme.FontSize != 15 || a.mzUserOptions(a.mdPal).Theme.FontSize != textBody {
				t.Fatal("reset")
			}
		}
	}
}
func TestFolioPicker(t *testing.T) {
	sh := newSettingsHarness(t, "ui", 4200)
	sh.a.settingsTree = map[string]any{"ui": map[string]any{"replyStyle": "reading"}}
	sh.frames(10)
	if err := sh.tt.Click("书页"); err != nil {
		t.Fatal(err)
	}
	sh.frames(8)
	if sh.a.sw.str("ui.replyStyle") != "folio" {
		t.Fatal("folio selection")
	}
	if err := sh.tt.Click("Classic"); err != nil {
		t.Fatal(err)
	}
	sh.frames(6)
	if sh.a.sw.str("ui.replyStyle") != "classic" {
		t.Fatal("reset")
	}
}
