package app

import (
	"github.com/egoist/mygo/ui"
	"image/png"
	"os"
	"testing"
)

func TestHudWorkingFan(t *testing.T) {
	prev := qwPlItems
	defer func() { qwPlSetStatusBar(prev); hudOrbit = "" }()
	a, _ := liveApp()
	item := qwPlStatusItem{ID: "hud-suite:working", PluginID: "hud-suite", Text: "Astra +5", Visible: true, Tooltip: "Astra\nGemini Neon\nClaude\nDeepSeek\nGemini Carbon\nCodex"}
	qwPlSetStatusBar([]qwPlStatusItem{item})
	tt := ui.NewTester(a.View, 860, 640)
	frames := func() {
		for i := 0; i < 4; i++ {
			tt.Frame()
			tt.Advance(200e6)
		}
		tt.Frame()
	}
	frames()
	if err := tt.Click(item.Text); err != nil {
		t.Fatal(err)
	}
	frames()
	if !tt.HasText("Claude") {
		t.Fatalf("missing agent, open=%v texts=%q", hudOrbit, tt.Texts())
	}
	for i, n := range []string{"light", "dark"} {
		tt.SetDark(i == 1)
		frames()
		if dir := os.Getenv("HUD_TEST_SHOTS"); dir != "" {
			f, e := os.Create(dir + "/native-" + n + ".png")
			if e != nil {
				t.Fatal(e)
			}
			if err := png.Encode(f, tt.Image()); err != nil {
				t.Fatal(err)
			}
			f.Close()
		}
	}
	item.Text = "Astra"
	item.Tooltip = "Astra"
	qwPlSetStatusBar([]qwPlStatusItem{item})
	frames()
	if tt.HasText("Claude") || !tt.HasText("Astra") {
		t.Fatal("stale agents")
	}
}

func TestStudioRoster(t *testing.T) {
	for _, note := range []string{"无子代理", "无运行项", "有待处理", "状态待核"} {
		_, members, text := hudRoster("Host\n" + note)
		if len(members) != 0 || note != text {
			t.Fatal("placeholder treated as agent")
		}
	}
	_, members, _ := hudRoster("Host\nA\n△ B")
	if len(members) != 2 {
		t.Fatal("lost a real agent")
	}
}

func TestStudioChapterNames(t *testing.T) {
	if chapterName(cvTurn{}, 3) != "第 4 轮" || chapterName(cvTurn{title: "A\n  B"}, 1) != "A B" {
		t.Fatal("chapter labels")
	}
	if absStudio(-9) != 9 || absStudio(4) != 4 {
		t.Fatal("snap")
	}
}
