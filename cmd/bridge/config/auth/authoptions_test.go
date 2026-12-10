package auth

import (
	"flag"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/stretchr/testify/require"
	"k8s.io/client-go/rest"

	"github.com/openshift/console/cmd/bridge/config/flagvalues"
	"github.com/openshift/console/cmd/bridge/config/session"
	"github.com/openshift/console/pkg/server"
)

func withBearerAuthorizedParties(args []string, authorizedParties string) []string {
	return append(slices.Clone(args), "--user-auth-oidc-bearer-authorized-parties="+authorizedParties)
}

func completeAuthOptions(t *testing.T, args []string) (*CompletedOptions, error) {
	t.Helper()

	fs := flag.NewFlagSet("bridge", flag.ContinueOnError)
	opts := NewAuthOptions()
	opts.AddFlags(fs)
	require.NoError(t, fs.Parse(args))

	return opts.Complete()
}

func TestAuthOptions_BearerAuthorizedParties(t *testing.T) {
	oidc := []string{
		"--user-auth=oidc",
		"--user-auth-oidc-issuer-url=https://issuer.example.com",
		"--user-auth-oidc-client-id=console",
		"--user-auth-oidc-client-secret=fake-secret",
	}
	openShift := []string{
		"--user-auth=openshift",
		"--user-auth-oidc-client-id=console",
		"--user-auth-oidc-client-secret=fake-secret",
	}
	disabled := []string{"--user-auth=disabled"}

	tests := []struct {
		name    string
		args    []string
		want    []string
		wantErr bool
	}{
		{
			name: "oidc without the flag",
			args: oidc,
		},
		{
			name: "oidc with the flag",
			args: withBearerAuthorizedParties(oidc, "native-app,command-line-app"),
			want: []string{"native-app", "command-line-app"},
		},
		{
			name: "oidc with an empty flag",
			args: withBearerAuthorizedParties(oidc, ""),
		},
		{
			name: "oidc with empty entries",
			args: withBearerAuthorizedParties(oidc, "native-app,,"),
			want: []string{"native-app"},
		},
		{
			name: "oidc with spaces around entries",
			args: withBearerAuthorizedParties(oidc, " native-app , command-line-app"),
			want: []string{"native-app", "command-line-app"},
		},
		{
			name: "oidc with only spaces",
			args: withBearerAuthorizedParties(oidc, " , "),
		},
		{
			name: "openshift without the flag",
			args: openShift,
		},
		{
			name:    "openshift with the flag",
			args:    withBearerAuthorizedParties(openShift, "native-app"),
			wantErr: true,
		},
		{
			name: "openshift with an empty flag",
			args: withBearerAuthorizedParties(openShift, ""),
		},
		{
			name: "openshift with only spaces",
			args: withBearerAuthorizedParties(openShift, " "),
		},
		{
			name: "disabled without the flag",
			args: disabled,
		},
		{
			name:    "disabled with the flag",
			args:    withBearerAuthorizedParties(disabled, "native-app"),
			wantErr: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			completed, err := completeAuthOptions(t, tt.args)
			if tt.wantErr {
				require.Error(t, err)
				return
			}

			require.NoError(t, err)
			require.ElementsMatch(t, tt.want, completed.BearerAuthorizedParties)
		})
	}
}

func TestCompletedOptions_ApplyTo_BearerAuthenticator(t *testing.T) {
	issuer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{
 "issuer": "http://%[1]s",
 "authorization_endpoint": "http://%[1]s/auth",
 "token_endpoint": "http://%[1]s/token",
 "jwks_uri": "http://%[1]s/keys"
}`, r.Host)
	}))
	defer issuer.Close()

	keyDir := t.TempDir()
	sessionOptions := session.NewSessionOptions()
	sessionOptions.CookieEncryptionKeyPath = filepath.Join(keyDir, "encryption-key")
	sessionOptions.CookieAuthenticationKeyPath = filepath.Join(keyDir, "authentication-key")
	require.NoError(t, os.WriteFile(sessionOptions.CookieEncryptionKeyPath, make([]byte, 32), 0600))
	require.NoError(t, os.WriteFile(sessionOptions.CookieAuthenticationKeyPath, make([]byte, 64), 0600))

	sessionConfig, err := sessionOptions.Complete(flagvalues.AuthTypeOIDC)
	require.NoError(t, err)

	oidc := []string{
		"--user-auth=oidc",
		"--user-auth-oidc-issuer-url=" + issuer.URL,
		"--user-auth-oidc-client-id=console",
		"--user-auth-oidc-client-secret=fake-secret",
	}

	tests := []struct {
		name                    string
		args                    []string
		wantBearerAuthenticator bool
	}{
		{
			name: "without the flag",
			args: oidc,
		},
		{
			name: "with an empty flag",
			args: withBearerAuthorizedParties(oidc, ""),
		},
		{
			name:                    "with the flag",
			args:                    withBearerAuthorizedParties(oidc, "native-app"),
			wantBearerAuthenticator: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			completed, err := completeAuthOptions(t, tt.args)
			require.NoError(t, err)

			srv := &server.Server{
				BaseURL:                        &url.URL{Scheme: "https", Host: "console.example.com"},
				InternalProxiedK8SClientConfig: &rest.Config{},
			}
			require.NoError(t, completed.ApplyTo(srv, nil, "", sessionConfig))

			// The server compares the field with nil, so the comparison is the same
			// here. require.Nil would also pass for a nil pointer in the interface.
			require.Equal(t, tt.wantBearerAuthenticator, srv.BearerAuthenticator != nil)
		})
	}
}
