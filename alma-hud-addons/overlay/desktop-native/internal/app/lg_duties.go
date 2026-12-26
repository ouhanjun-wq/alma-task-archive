package app

import (
	"encoding/json"
	"github.com/yetone/alma/desktop-native/internal/api"
	"os"
	"path/filepath"
	"sync"
)

// Local presentation labels. Never assign a rank, edit the roster or infer a
// desktop handoff from a relay's configured model.
type lgDutyLabel struct{ Callsign, Role, Title, Detail string }

var lgDutyLabels = sync.OnceValue(func() map[string]lgDutyLabel {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil
	}
	path := filepath.Join(home, "Library", "Application Support", "alma", "legion", "hud-duties.json")
	stat, err := os.Lstat(path)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() > 262144 {
		return nil
	}
	data, err := os.ReadFile(path)
	var labels map[string]lgDutyLabel
	if err != nil || json.Unmarshal(data, &labels) != nil {
		return nil
	}
	return labels
})

func lgDuty(u api.LegionUnit) lgDutyLabel {
	d := lgDutyLabels()[u.ID]
	if d.Callsign != u.Callsign || d.Role != u.Role {
		return lgDutyLabel{}
	}
	return d
}
