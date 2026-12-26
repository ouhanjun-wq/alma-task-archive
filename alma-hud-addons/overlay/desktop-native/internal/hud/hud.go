package hud

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"syscall"
	"time"
)

// Manager discovers and reuses the live loopback runtime created by the
// hud-suite Alma plugin without running duplicate collectors.
type Manager struct {
	mu          sync.RWMutex
	home        string
	runtimeFile string
	httpClient  *http.Client
	endpoint    *RuntimeEndpoint
	lastStatus  HubStatus
}

func NewManager() *Manager {
	home, _ := os.UserHomeDir()
	return &Manager{
		home:        home,
		runtimeFile: filepath.Join(home, ".config", "alma", "plugin-runtime", "hud-suite.json"),
		httpClient:  &http.Client{Timeout: 2500 * time.Millisecond},
		lastStatus: HubStatus{
			State: "offline",
			Label: "待连接",
		},
	}
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || err == syscall.EPERM
}

// Discover reads and health-checks ~/.config/alma/plugin-runtime/hud-suite.json.
func (m *Manager) Discover() (*RuntimeEndpoint, HubStatus) {
	raw, err := os.ReadFile(m.runtimeFile)
	if err != nil {
		st := HubStatus{State: "offline", Label: "插件未启动", Error: "未找到 hud-suite 运行态文件"}
		m.mu.Lock()
		m.endpoint = nil
		m.lastStatus = st
		m.mu.Unlock()
		return nil, st
	}
	var ep RuntimeEndpoint
	if err := json.Unmarshal(raw, &ep); err != nil || ep.Port <= 0 || ep.Token == "" || ep.BaseURL == "" {
		st := HubStatus{State: "offline", Label: "配置无效", Error: "运行态配置格式异常"}
		m.mu.Lock()
		m.endpoint = nil
		m.lastStatus = st
		m.mu.Unlock()
		return nil, st
	}
	if !processAlive(ep.PID) {
		st := HubStatus{State: "offline", Label: "已退出", Error: "插件进程已退出"}
		m.mu.Lock()
		m.endpoint = nil
		m.lastStatus = st
		m.mu.Unlock()
		return nil, st
	}
	var health struct {
		OK         bool `json:"ok"`
		Connection struct {
			State    string `json:"state"`
			Label    string `json:"label"`
			Revision int    `json:"revision"`
		} `json:"connection"`
	}
	resp, err := m.httpClient.Get(ep.BaseURL + "/api/health")
	if err != nil {
		st := HubStatus{State: "offline", Label: "无法连接", Error: err.Error()}
		m.mu.Lock()
		m.endpoint = nil
		m.lastStatus = st
		m.mu.Unlock()
		return nil, st
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK || json.NewDecoder(resp.Body).Decode(&health) != nil || !health.OK {
		st := HubStatus{State: "offline", Label: "异常", Error: fmt.Sprintf("health HTTP %d", resp.StatusCode)}
		m.mu.Lock()
		m.endpoint = nil
		m.lastStatus = st
		m.mu.Unlock()
		return nil, st
	}
	st := HubStatus{
		Connected: true,
		BaseURL:   ep.BaseURL,
		State:     health.Connection.State,
		Label:     health.Connection.Label,
		Revision:  health.Connection.Revision,
	}
	m.mu.Lock()
	m.endpoint = &ep
	m.lastStatus = st
	m.mu.Unlock()
	return &ep, st
}

// ConsoleURL builds an authenticated URL for the unified web view.
func (m *Manager) ConsoleURL(extra url.Values) string {
	ep, _ := m.Discover()
	if ep == nil {
		return ""
	}
	q := url.Values{}
	q.Set("token", ep.Token)
	for k, vals := range extra {
		for _, v := range vals {
			q.Add(k, v)
		}
	}
	return ep.BaseURL + "/?" + q.Encode()
}

// Status returns the last cached HubStatus.
func (m *Manager) Status() HubStatus {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.lastStatus
}

// ReadPacket enforces Go-side read-only whitelist guards.
func (m *Manager) ReadPacket(rawPath string) (string, string, error) {
	return SafeReadPacket(rawPath, DefaultAllowedRoots(m.home))
}

// Close releases manager references cleanly.
func (m *Manager) Close() {
	m.mu.Lock()
	m.endpoint = nil
	m.mu.Unlock()
}
