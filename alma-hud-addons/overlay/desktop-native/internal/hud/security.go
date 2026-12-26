package hud

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"unicode/utf8"
)

const MaxPacketBytes = 16 * 1024 * 1024

var (
	taskIDRe    = regexp.MustCompile(`^task:[0-9a-f]{18}$`)
	sessionIDRe = regexp.MustCompile(`^[a-zA-Z0-9_-][a-zA-Z0-9:_-]{0,96}$`)
	emailRe     = regexp.MustCompile(`[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}`)
	secretRe    = regexp.MustCompile(`(?i)(?:-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?-----END [\w ]*PRIVATE KEY-----|\b(?:sk|ghp|gho|xoxb|xoxp|AIza)[-_][A-Za-z0-9_-]{10,}|\bbearer\s+[A-Za-z0-9._-]{16,})`)
	kvSecretRe  = regexp.MustCompile(`(?i)((?:api[_ -]?key|access[_ -]?token|password|secret|cookie|authorization)\s*[:=]\s*['"]?)[^\s'",;]{8,}`)

	ErrInvalidID     = errors.New("hud: invalid identifier")
	ErrForbiddenPath = errors.New("hud: path outside allowed roots or disallowed type")
	ErrTooLarge      = errors.New("hud: file exceeds 16 MB read-only limit")
	ErrInvalidUTF8   = errors.New("hud: file is not valid UTF-8")
)

var allowedOpenExts = map[string]bool{
	".pdf": true, ".jpg": true, ".jpeg": true, ".png": true, ".heic": true,
	".mov": true, ".mp4": true, ".webp": true, ".txt": true, ".md": true, ".rtf": true,
}

var allowedTextReadExts = map[string]bool{
	".txt": true, ".md": true, ".rtf": true, ".json": true,
	".csv": true, ".log": true, ".yml": true, ".yaml": true,
}

// ValidateTaskID verifies the canonical task:<18-hex> format.
func ValidateTaskID(id string) bool {
	return taskIDRe.MatchString(id)
}

// ValidateSessionID verifies a safe local session ID string.
func ValidateSessionID(id string) bool {
	return sessionIDRe.MatchString(id)
}

// RedactSensitive strips API tokens, private keys, and optionally email addresses.
func RedactSensitive(s string, maskEmails bool) string {
	out := secretRe.ReplaceAllString(s, "[凭据已脱敏]")
	out = kvSecretRe.ReplaceAllString(out, "${1}[已脱敏]")
	if maskEmails {
		out = emailRe.ReplaceAllString(out, "本地账号")
	}
	return out
}

// DefaultAllowedRoots returns the 4 sanctioned read-only roots under HOME.
func DefaultAllowedRoots(home string) []string {
	return []string{
		filepath.Join(home, "AI-Collab"),
		filepath.Join(home, ".ai-collab"),
		filepath.Join(home, "Library", "Application Support", "local.aicollab.hudchat"),
		filepath.Join(home, "Documents", "Alma"),
	}
}

func resolveWithinRoots(raw string, roots []string) (string, error) {
	if raw == "" || strings.ContainsRune(raw, 0) {
		return "", ErrForbiddenPath
	}
	if !filepath.IsAbs(raw) {
		return "", ErrForbiddenPath
	}
	real, err := filepath.EvalSymlinks(raw)
	if err != nil {
		return "", err
	}
	clean := filepath.Clean(real)
	for _, root := range roots {
		rReal, err := filepath.EvalSymlinks(root)
		if err != nil {
			rReal = filepath.Clean(root)
		} else {
			rReal = filepath.Clean(rReal)
		}
		if clean == rReal || strings.HasPrefix(clean, rReal+string(filepath.Separator)) {
			return clean, nil
		}
	}
	return "", ErrForbiddenPath
}

// ValidateOpenPath enforces symlink resolution, home boundary, and the 11 safe
// non-executable extensions permitted for native open actions.
func ValidateOpenPath(raw, home string) (string, error) {
	resolved, err := resolveWithinRoots(raw, []string{home})
	if err != nil {
		return "", ErrForbiddenPath
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return "", err
	}
	if info.IsDir() {
		return "", ErrForbiddenPath
	}
	ext := strings.ToLower(filepath.Ext(resolved))
	if !allowedOpenExts[ext] {
		return "", ErrForbiddenPath
	}
	return resolved, nil
}

// SafeReadPacket resolves symlinks and enforces root whitelist, extension
// whitelist, 16 MB limit, and valid UTF-8 before returning redacted text.
func SafeReadPacket(raw string, roots []string) (string, string, error) {
	resolved, err := resolveWithinRoots(raw, roots)
	if err != nil {
		return "", "", err
	}
	ext := strings.ToLower(filepath.Ext(resolved))
	if !allowedTextReadExts[ext] {
		return "", "", ErrForbiddenPath
	}
	info, err := os.Stat(resolved)
	if err != nil {
		return "", "", err
	}
	if !info.Mode().IsRegular() {
		return "", "", ErrForbiddenPath
	}
	if info.Size() > MaxPacketBytes {
		return "", "", ErrTooLarge
	}
	data, err := os.ReadFile(resolved)
	if err != nil {
		return "", "", err
	}
	if !utf8.Valid(data) {
		return "", "", ErrInvalidUTF8
	}
	return resolved, RedactSensitive(string(data), true), nil
}
