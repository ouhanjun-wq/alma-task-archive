// Compiled into the separate local build only.
package main

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
)

func init() {
	exe, err := os.Executable()
	if err != nil {
		panic(err)
	}
	root := filepath.Clean(filepath.Join(filepath.Dir(exe), "../../.."))
	home := filepath.Join(root, "profile")
	os.Setenv("HOME", home)
	os.Setenv("ALMA_DATA_DIR", filepath.Join(home, "Library", "Application Support", "alma"))
	os.Setenv("ALMA_PLUGINS_DIR", filepath.Join(home, ".config", "alma", "plugins"))
	os.Setenv("ALMA_APP_PATH", filepath.Join(root, "alma"))
	os.Setenv("ALMA_STUDIO_ROOT", filepath.Join(root, "alma"))
	os.Setenv("ALMA_NATIVE_BUNDLE", "1")
	os.Setenv("ALMA_SERVER_CMD", "hud-local-backend")
	os.Setenv("ALMA_PORT", "23001")
	os.Setenv("ALMA_API_URL", "http://127.0.0.1:23001")
	os.Setenv("PATH", filepath.Join(root, "tools")+":"+filepath.Join(root, "alma", "bin")+":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
	if len(os.Args) == 2 && os.Args[1] == "--hud-path-check" {
		fmt.Println(root)
		os.Exit(0)
	}
	l, e := net.Listen("tcp", "127.0.0.1:23001")
	if e != nil {
		fmt.Fprintln(os.Stderr, "23001 正在使用，未连接其他 Alma")
		os.Exit(1)
	}
	l.Close()
}
