package hud

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

var (
	ErrActiveApprovalPending = errors.New("hud: cannot switch while approvals are pending or state is unknown")
	ErrBackupMismatch        = errors.New("hud: backup checksum mismatch")
)

func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func atomicWrite(target string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".hud-tmp-*")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, target); err != nil {
		return err
	}
	cleanup = false
	return nil
}

// PlanTakeover checks whether Agent HUD's native edge bar can safely be hidden.
// Passing activeApprovals < 0 indicates an unknown approval state and blocks.
func PlanTakeover(settingsPath string, activeApprovals int) (TakeoverPlan, error) {
	raw, err := os.ReadFile(settingsPath)
	if err != nil {
		return TakeoverPlan{}, err
	}
	var root map[string]any
	if err := json.Unmarshal(raw, &root); err != nil {
		return TakeoverPlan{}, err
	}
	curVis := true
	if s, ok := root["settings"].(map[string]any); ok {
		if v, ok := s["hudVisible"].(bool); ok {
			curVis = v
		}
	}
	plan := TakeoverPlan{
		CanProceed:      true,
		ActiveApprovals: activeApprovals,
		SettingsPath:    settingsPath,
		CurrentVisible:  curVis,
	}
	if activeApprovals != 0 {
		plan.CanProceed = false
		if activeApprovals < 0 {
			plan.Reason = "待审批状态未知，已拦截切换"
		} else {
			plan.Reason = fmt.Sprintf("存在 %d 项待处理审批，已拦截切换", activeApprovals)
		}
	}
	return plan, nil
}

// ApplyTakeover backs up settings.json atomically and flips hudVisible=false
// while ensuring showMenuBarIcon=true as a manual escape hatch.
func ApplyTakeover(settingsPath, backupDir string, activeApprovals int) (TakeoverReceipt, error) {
	plan, err := PlanTakeover(settingsPath, activeApprovals)
	if err != nil {
		return TakeoverReceipt{}, err
	}
	if !plan.CanProceed {
		return TakeoverReceipt{}, ErrActiveApprovalPending
	}
	orig, err := os.ReadFile(settingsPath)
	if err != nil {
		return TakeoverReceipt{}, err
	}
	stamp := time.Now().UTC().Format("20060102T150405Z")
	backupPath := filepath.Join(backupDir, fmt.Sprintf("settings-%s.json.bak", stamp))
	if err := atomicWrite(backupPath, orig, 0o600); err != nil {
		return TakeoverReceipt{}, err
	}
	var root map[string]any
	if err := json.Unmarshal(orig, &root); err != nil {
		return TakeoverReceipt{}, err
	}
	settingsMap, ok := root["settings"].(map[string]any)
	if !ok {
		settingsMap = map[string]any{}
		root["settings"] = settingsMap
	}
	settingsMap["hudVisible"] = false
	settingsMap["showMenuBarIcon"] = true
	next, err := json.MarshalIndent(root, "", "  ")
	if err != nil {
		return TakeoverReceipt{}, err
	}
	next = append(next, '\n')
	if err := atomicWrite(settingsPath, next, 0o600); err != nil {
		return TakeoverReceipt{}, err
	}
	return TakeoverReceipt{
		SettingsPath: settingsPath,
		BackupPath:   backupPath,
		BackupSHA256: sha256Hex(orig),
		CreatedAt:    stamp,
	}, nil
}

// RollbackTakeover verifies the backup digest and restores the exact original bytes.
func RollbackTakeover(settingsPath string, receipt TakeoverReceipt) error {
	backupBytes, err := os.ReadFile(receipt.BackupPath)
	if err != nil {
		return err
	}
	if receipt.BackupSHA256 != "" && sha256Hex(backupBytes) != receipt.BackupSHA256 {
		return ErrBackupMismatch
	}
	return atomicWrite(settingsPath, backupBytes, 0o600)
}
