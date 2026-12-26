package acpsession

import (
	"strconv"
	"testing"
)

func TestPerfFifo(t *testing.T) {
	m := map[string]int{}
	var keys []string
	for i := 0; i < 5001; i++ {
		trackPut(m, &keys, strconv.Itoa(i), i)
	}
	if len(m) != 4001 || keys[0] != "1000" || m["5000"] != 5000 {
		t.Fatal(len(m), keys[0])
	}
	trackPut(m, &keys, "5000", 42)
	if len(keys) != len(m) || m["5000"] != 42 {
		t.Fatal("duplicate")
	}
}
