package fixture

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"tailscale.com/net/netns"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

// JavaScript tests spawn this binary, read its URL, then close stdin to stop
// the control server and its local DERP/STUN endpoints. Using a test binary
// gives the upstream integration helpers the live testing.T they expect.
func TestControl(t *testing.T) {
	netns.SetEnabled(false)
	control := &testcontrol.Server{
		DERPMap:        integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1"),
		RequireAuth:    os.Getenv("TSTESTCONTROL_REQUIRE_AUTH") == "1",
		RequireAuthKey: os.Getenv("TSTESTCONTROL_REQUIRE_AUTHKEY"),
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /auth/", func(w http.ResponseWriter, r *http.Request) {
		if !control.CompleteAuth(r.URL.Path) {
			http.NotFound(w, r)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
	mux.Handle("/", control)
	control.HTTPTestServer = httptest.NewUnstartedServer(mux)
	control.HTTPTestServer.Start()
	t.Cleanup(control.HTTPTestServer.Close)
	fmt.Println(control.HTTPTestServer.URL)
	if _, err := io.Copy(io.Discard, os.Stdin); err != nil {
		t.Fatal(err)
	}
}
