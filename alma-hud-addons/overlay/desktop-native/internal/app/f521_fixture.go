package app

import (
	"encoding/json"
	"github.com/yetone/alma/desktop-native/internal/i18n"
	"image/png"
	"log"
	"os"
	"sync"
	"time"

	"github.com/egoist/mygo/ui"

	"github.com/yetone/alma/desktop-native/internal/api"
)

func fixture521ev(typ string, data any) api.Event {
	b, _ := json.Marshal(data)
	return api.Event{Type: typ, Data: b}
}

func fixture521mustMsg(id, role, text string, depth int) api.Message {
	return api.Message{
		ID: id, ThreadID: "t1",
		Message:  api.UIMessage{ID: id, Role: role, Parts: []api.Part{{Type: "text", Text: text}}},
		Metadata: api.Meta{Depth: &depth},
	}
}

func fixture521liveApp() (*App, *threadState) {
	a := New()
	a.threadsReady = true
	a.threads = []api.Thread{{ID: "t1", Title: "Hello", UpdatedAt: time.Now().UTC().Format(time.RFC3339)}}
	a.current = "t1"
	ts := a.state("t1")
	ts.data = &api.ThreadWithMessages{Thread: a.threads[0]}
	return a, ts
}

// Numeric-only startup evidence. No identifiers, drafts, or rendered strings.
var firstFolio, firstUsage sync.Once

func recordFolio(size float32, charter, menlo bool) {
	firstFolio.Do(func() { log.Printf("F521 folio rendered size=%.0f charter=%t menlo=%t", size, charter, menlo) })
}
func recordUsage() { firstUsage.Do(func() { log.Print("F521 meter rendered: matched active thread") }) }
func F521Fixture(style string, width int, dark bool) error {
	cvOnboardingAuto = func() bool { return false }
	frRevealBootAuto = func() bool { return false }
	cvOnbMedia = func() bool { return false }
	i18n.SetLanguage("zh-CN")
	a, ts := fixture521liveApp()
	defer a.Close()
	prefs := map[string]any{"replyStyle": style}
	a.settingsTree = map[string]any{"ui": prefs}
	a.threads[0].Title = "排版实测 · 合成示例"
	ts.data.Thread.Title = a.threads[0].Title
	a.handleEvent(fixture521ev("message_added", fixture521mustMsg("u1", "user", "怎么判断机器人有没有减速？", 0)))
	a.handleEvent(fixture521ev("message_added", fixture521mustMsg("a1", "assistant", "看速度曲线的**斜率**。曲线往下走，说明速度的数值在变小。先看一个向前行驶的例子。\n\n## 从速度到加速度\n\n在 2 秒内，速度从 6 m/s 降到 2 m/s。用 `delta_v` 表示速度变化量。\n\n```python\nv0, v1 = 6, 2\ndelta_v = v1 - v0\na = delta_v / 2\nprint(a)  # -2.0\n```\n\n| 时间 | 速度 |\n| --- | ---: |\n| 0 s | 6 m/s |\n| 2 s | 2 m/s |\n\n> 速度和加速度方向相反，速率才会减小。\n", 1)))
	qwPlSetStatusBar([]qwPlStatusItem{{ID: "hud-suite:meter", PluginID: "hud-suite", Text: "≈8,351 tok · ≈46.2 tok/s", ThreadID: a.current, Visible: true}})
	tt := ui.NewTester(a.View, width, 960)
	tt.SetDark(dark)
	for i := 0; i < 23; i++ {
		tt.Frame()
		tt.Advance(80e6)
	}

	if !tt.HasText("delta_v") || !tt.HasText("46.2 tok/s") {
		return os.ErrInvalid
	}
	return png.Encode(os.Stdout, tt.Image())
}
