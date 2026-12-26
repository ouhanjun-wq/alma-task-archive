//go:build !darwin

package hud

import "github.com/egoist/mygo"

func ConfigureEdgePanel(_ *mygo.Window) {}
func ConfigureMiniPanel(_ *mygo.Window) {}

func QuerySystemPowerAndMotion() PowerState {
	return PowerState{OnAC: true, ReduceMotion: false, EnhancedReady: true}
}
