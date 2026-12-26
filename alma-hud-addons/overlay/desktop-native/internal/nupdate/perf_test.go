package nupdate

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
)

func TestPerfNoAdminOnQuit(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip()
	}
	root := t.TempDir()
	work := filepath.Join(root, "work")
	marker := filepath.Join(root, "prompt")
	if err := os.Mkdir(work, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(work, "elevate.sh"), []byte("touch \""+marker+"\""), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(work, "quit"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := exec.Command("/bin/sh", "-c", unixHelper, "swap", "9999999", "dummy", "dummy", work, "/usr/bin/true").Run(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("admin prompt on quit")
	}
}
