package hud

// RuntimeEndpoint describes the local loopback server published by the
// ~/.config/alma/plugins/hud-suite plugin (mode 0600 file).
type RuntimeEndpoint struct {
	PID       int    `json:"pid"`
	Port      int    `json:"port"`
	Token     string `json:"token"`
	BaseURL   string `json:"baseUrl"`
	UpdatedAt int64  `json:"updatedAt"`
}

// PowerState reflects the host power source and accessibility motion flags.
type PowerState struct {
	OnAC          bool `json:"onAC"`
	ReduceMotion  bool `json:"reduceMotion"`
	EnhancedReady bool `json:"enhancedReady"`
}

// QuotaSummary holds one sanitized provider quota block for native rendering.
type QuotaSummary struct {
	ID            string   `json:"id"`
	Name          string   `json:"name"`
	DisplayValue  string   `json:"displayValue"`
	RemainingText string   `json:"remainingText"`
	UsedPercent   *float64 `json:"usedPercent"`
	Status        string   `json:"status"`
}

// HubStatus summarizes connectivity to the local HUD runtime.
type HubStatus struct {
	Connected bool   `json:"connected"`
	BaseURL   string `json:"baseUrl"`
	State     string `json:"state"`
	Label     string `json:"label"`
	Revision  int    `json:"revision"`
	Error     string `json:"error,omitempty"`
}

// TakeoverPlan describes a preflight check before hiding Agent HUD's native strip.
type TakeoverPlan struct {
	CanProceed      bool   `json:"canProceed"`
	ActiveApprovals int    `json:"activeApprovals"`
	Reason          string `json:"reason,omitempty"`
	SettingsPath    string `json:"settingsPath"`
	CurrentVisible  bool   `json:"currentVisible"`
}

// TakeoverReceipt records the backup created during a silent takeover switch.
type TakeoverReceipt struct {
	SettingsPath string `json:"settingsPath"`
	BackupPath   string `json:"backupPath"`
	BackupSHA256 string `json:"backupSha256"`
	CreatedAt    string `json:"createdAt"`
}
