package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPerfStaleBundle(t *testing.T) {
	repo := t.TempDir()
	d := filepath.Join(repo, "electron", "plugins")
	if err := os.MkdirAll(d, 0700); err != nil {
		t.Fatal(err)
	}
	src := filepath.Join(d, "test.ts")
	bundle := filepath.Join(repo, "server.mjs")
	for _, p := range []string{src, bundle} {
		if err := os.WriteFile(p, nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	if electronNewer(repo, bundle) {
		t.Fatal("fresh bundle")
	}
	later := time.Now().Add(time.Minute)
	if err := os.Chtimes(src, later, later); err != nil {
		t.Fatal(err)
	}
	if !electronNewer(repo, bundle) {
		t.Fatal("stale bundle")
	}
}
