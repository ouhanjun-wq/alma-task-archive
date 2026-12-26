package nativepower

import (
	"testing"
	"time"
)

func TestPhoneScreenFeed(t *testing.T) {
	now := time.Now()
	s := &Service{Now: func() time.Time { return now }}
	if s.ScreenReady() {
		t.Fatal("unknown")
	}
	ok := false
	s.seenScreen = &ok
	s.screenAt = now
	if s.ScreenReady() {
		t.Fatal("denied")
	}
	ok = true
	if !s.ScreenReady() {
		t.Fatal("granted")
	}
	now = now.Add(16 * time.Second)
	if s.ScreenReady() {
		t.Fatal("stale")
	}
}
