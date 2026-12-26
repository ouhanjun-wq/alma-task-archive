package screenlive

import (
	"github.com/coder/websocket"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestPhoneScreenDeniedBeforeHub(t *testing.T) {
	k, _ := socketRig(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		k.ServeHTTP(w, r, Options{ScreenReady: func() bool { return false }}, false, true)
	}))
	defer srv.Close()
	c := dialScreen(t, srv, "")
	m, err := readMsg(t, c)
	if err != nil || m.Val("code") != "screen_permission_required" || m.Val("retryable") != false {
		t.Fatalf("denial %v: %v", m, err)
	}
	if _, err = readMsg(t, c); websocket.CloseStatus(err) != 1008 {
		t.Fatalf("close: %v", err)
	}
	waitLive(t, k, 0)
}
