package app

import (
	"testing"
	"time"

	"github.com/egoist/mygo/ui"
)

func TestSrcOverlaysDiscardsLateListAnchors(t *testing.T) {
	a := &App{}
	s := a.srcS()
	const citation = srcCiteScheme + "message/1/1"
	const reference = "reference"
	const uri = "alma://thread/example"
	result := srcResult{Title: "Cited article", URL: "https://example.invalid/article"}
	s.cites["message"] = &srcMsgCites{byIndex: map[int]*srcResult{1: &result}}
	list := ui.ListState{FollowEnd: true, Estimate: 400}
	var laidOutLate, overlaysBuilt, showChips bool
	chips := func(c *ui.Context) {
		a.srcCiteElement(citation, ui.ButtonBase(c).Label("Citation").Size(40, 20))
		a.srcChipElement(reference, uri, "Referenced thread", ui.ButtonBase(c).Label("Reference").Size(40, 20))
	}
	tt := ui.NewTester(func(c *ui.Context) {
		overlaysBuilt = false
		ui.Column(c).Fill().Children(func() {
			switch {
			case showChips:
				chips(c)
			case !laidOutLate:
				// The height estimate deliberately omits rows that layout adds.
				ui.List(c, &list, 300, func(int) {
					ui.Column(c).Height(20).Children(func() {
						if overlaysBuilt && !laidOutLate {
							chips(c)
							laidOutLate = true
						}
					})
				}).Width(400).Height(600)
			}
			a.srcOverlays(c, paletteLight)
			overlaysBuilt = true
		})
	}, 400, 600)
	if !laidOutLate {
		t.Fatal("virtual list did not build an anchor after overlays")
	}
	tt.Frame()
	if len(s.rects) != 0 {
		t.Fatalf("geometry retained for absent anchors: %v", s.rects)
	}
	showChips = true
	tt.Frame()
	if err := tt.Click("Citation"); err != nil {
		t.Fatal(err)
	}
	if !s.cite.open || !tt.HasText(result.Title) {
		t.Fatal("visible citation did not open its popover")
	}
	showChips = false
	tt.Frame()
	if s.cite.dest != "" || s.cite.open {
		t.Fatal("citation popover stayed open after its anchor disappeared")
	}
	showChips = true
	tt.Frame()
	r, ok := tt.Find("Reference")
	if !ok {
		t.Fatal("reference anchor missing")
	}
	tt.Move(r.X+r.W/2, r.Y+r.H/2)
	tt.Advance(srcCardOpenDelay + 20*time.Millisecond)
	if !s.ref.open || s.ref.dest != reference || !tt.HasText("Referenced thread") {
		t.Fatal("visible reference did not open its hover card")
	}
	showChips = false
	tt.Frame()
	if s.ref.dest != "" || s.ref.open {
		t.Fatal("reference hover card stayed open after its anchor disappeared")
	}
}
