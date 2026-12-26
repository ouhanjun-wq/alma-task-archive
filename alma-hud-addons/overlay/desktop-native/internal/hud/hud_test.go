package hud

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidators(t *testing.T) {
	if !ValidateTaskID("task:" + strings.Repeat("a", 18)) {
		t.Fatal("valid task rejected")
	}
	for _, bad := range []string{"task:123", "task:" + strings.Repeat("z", 18), "../etc/passwd", ""} {
		if ValidateTaskID(bad) {
			t.Fatal("unsafe task accepted")
		}
	}
	id := strings.Join([]string{strings.Repeat("a", 8), "bbbb", "cccc", "dddd", strings.Repeat("e", 12)}, "-")
	if !ValidateSessionID("antigravity:" + id) {
		t.Fatal("valid session rejected")
	}
	for _, bad := range []string{"../../secret", "a b", "bad/slash"} {
		if ValidateSessionID(bad) {
			t.Fatal("unsafe session accepted")
		}
	}
}

const fakeMail = "unit" + "@" + "example.invalid"

func TestRedactSensitive(t *testing.T) {
	testKey := "sk-" + strings.Repeat("z", 20)
	testMarker := strings.Repeat("x", 24)
	out := RedactSensitive("user "+fakeMail+" api_key="+testKey+" Bearer "+testMarker, true)
	for _, sample := range []string{fakeMail, testKey, testMarker} {
		if strings.Contains(out, sample) {
			t.Fatal("unredacted fixture")
		}
	}
}

func TestSafeReadPacketAndOpenPath(t *testing.T) {
	home := t.TempDir()
	allowedRoot := filepath.Join(home, "AI-Collab")
	if err := os.MkdirAll(allowedRoot, 0o700); err != nil {
		t.Fatal(err)
	}
	okFile := filepath.Join(allowedRoot, "note.md")
	if err := os.WriteFile(okFile, []byte("hello "+fakeMail), 0o600); err != nil {
		t.Fatal(err)
	}
	cmdFile := filepath.Join(allowedRoot, "run.command")
	if err := os.WriteFile(cmdFile, []byte("#!/bin/sh\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	outsideFile := filepath.Join(home, "outside.txt")
	if err := os.WriteFile(outsideFile, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	linkPath := filepath.Join(allowedRoot, "escape.txt")
	if err := os.Symlink(outsideFile, linkPath); err != nil {
		t.Fatal(err)
	}

	roots := DefaultAllowedRoots(home)
	_, txt, err := SafeReadPacket(okFile, roots)
	if err != nil {
		t.Fatalf("expected allowed md read: %v", err)
	}
	if strings.Contains(txt, fakeMail) {
		t.Fatalf("expected email redacted in packet: %s", txt)
	}
	if _, _, err := SafeReadPacket(cmdFile, roots); err == nil {
		t.Fatalf("expected .command rejected")
	}
	if _, _, err := SafeReadPacket(outsideFile, roots); err == nil {
		t.Fatalf("expected outside root rejected")
	}
	if _, _, err := SafeReadPacket(linkPath, roots); err == nil {
		t.Fatalf("expected symlink escape rejected")
	}
	if _, err := ValidateOpenPath(cmdFile, home); err == nil {
		t.Fatalf("expected ValidateOpenPath to reject .command")
	}
	if _, err := ValidateOpenPath(okFile, home); err != nil {
		t.Fatalf("expected ValidateOpenPath to allow .md: %v", err)
	}
}

func TestTakeoverAndRollback(t *testing.T) {
	dir := t.TempDir()
	settingsPath := filepath.Join(dir, "settings.json")
	backupDir := filepath.Join(dir, "backups")
	orig := []byte("{\n  \"settings\": {\n    \"hudVisible\": true,\n    \"showMenuBarIcon\": false\n  }\n}\n")
	if err := os.WriteFile(settingsPath, orig, 0o600); err != nil {
		t.Fatal(err)
	}

	// Blocked when approvals pending or unknown
	if _, err := ApplyTakeover(settingsPath, backupDir, 1); err != ErrActiveApprovalPending {
		t.Fatalf("expected block for pending approval, got %v", err)
	}
	if _, err := ApplyTakeover(settingsPath, backupDir, -1); err != ErrActiveApprovalPending {
		t.Fatalf("expected block for unknown approval state, got %v", err)
	}

	// Succeeds when clean
	receipt, err := ApplyTakeover(settingsPath, backupDir, 0)
	if err != nil {
		t.Fatalf("apply takeover failed: %v", err)
	}
	after, _ := os.ReadFile(settingsPath)
	if !strings.Contains(string(after), `"hudVisible": false`) || !strings.Contains(string(after), `"showMenuBarIcon": true`) {
		t.Fatalf("unexpected takeover settings: %s", after)
	}

	// Rollback restores exact original bytes
	if err := RollbackTakeover(settingsPath, receipt); err != nil {
		t.Fatalf("rollback failed: %v", err)
	}
	restored, _ := os.ReadFile(settingsPath)
	if !bytes.Equal(restored, orig) {
		t.Fatalf("restored bytes differ:\ngot:  %q\nwant: %q", restored, orig)
	}

	// Tampered backup is rejected
	if err := os.WriteFile(receipt.BackupPath, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := RollbackTakeover(settingsPath, receipt); err != ErrBackupMismatch {
		t.Fatalf("expected checksum mismatch error, got %v", err)
	}
}
