package threads

import (
	"net"
	"net/http"
)

// localComposerPeer limits native commit intake to direct loopback peers.
// The application's explicit editor intent is checked separately in Node.
func localComposerPeer(r *http.Request, phone bool) bool {
	if r == nil || phone || r.Header.Get("Origin") != "" {
		return false
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	return err == nil && net.ParseIP(host).IsLoopback()
}
