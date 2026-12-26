package threads

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/coder/websocket"
	"github.com/yetone/alma/server-go/internal/router"
)

func TestLocalComposerPeer(t *testing.T) {
	for _, tc := range []struct {
		name, addr, origin string
		phone, want        bool
	}{
		{name: "native loopback", addr: "127.0.0.1:22222", want: true},
		{name: "native IPv6 loopback", addr: "[::1]:22222", want: true},
		{name: "remote", addr: "192.0.2.1:22222"},
		{name: "browser", addr: "127.0.0.1:22222", origin: "http://127.0.0.1"},
		{name: "paired phone", addr: "127.0.0.1:22222", phone: true},
		{name: "invalid peer", addr: "localhost"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := &http.Request{RemoteAddr: tc.addr, Header: make(http.Header)}
			r.Header.Set("Origin", tc.origin)
			if got := localComposerPeer(r, tc.phone); got != tc.want {
				t.Fatalf("got %v, want %v", got, tc.want)
			}
		})
	}
}

func TestLocalComposerEnvelope(t *testing.T) {
	node := &fakeNode{t: t, conns: make(chan *websocket.Conn, 1), envs: make(chan envelope, 16)}
	backend := httptest.NewServer(node)
	defer backend.Close()
	svc := New(func() string { return "ws" + strings.TrimPrefix(backend.URL, "http") }, "s3cret", nil, nil,
		func(r *http.Request) bool { return r.Header.Get("X-Phone") == "1" })
	reg := router.New("all")
	Register(reg, svc)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	Run(ctx, reg, svc)
	frontend := httptest.NewServer(svc.Channel)
	defer frontend.Close()
	dial := func(headers http.Header, want bool) {
		client, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(frontend.URL, "http"), &websocket.DialOptions{HTTPHeader: headers})
		if err != nil {
			t.Fatal(err)
		}
		defer client.CloseNow()
		if got := wantEnv(t, node, "open").LocalComposer; got != want {
			t.Fatalf("trusted open = %v, want %v", got, want)
		}
		if err := client.Write(ctx, websocket.MessageText, []byte(`{"type":"generate_response","data":{"nativeComposerCommit":true}}`)); err != nil {
			t.Fatal(err)
		}
		wantEnv(t, node, "message")
	}
	dial(nil, true)
	wantEnv(t, node, "close")
	dial(http.Header{"X-Phone": {"1"}}, false)
}
