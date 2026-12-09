package oauth2

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
	"k8s.io/client-go/rest"

	"github.com/openshift/console/pkg/auth"
)

const (
	testAuthorizedParty      = "native-app"
	testOtherAuthorizedParty = "command-line-app"
)

func newTestBearerAuthenticator(t *testing.T, config *Config, authorizedParties []string) (*BearerAuthenticator, error) {
	t.Helper()

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)

	config.ClientSecret = testClientSecret
	config.RedirectURL = "http://example.com/callback"
	config.K8sConfig = &rest.Config{}

	authenticator, err := NewOAuth2Authenticator(ctx, config)
	require.NoError(t, err)

	return NewBearerAuthenticator(authenticator, authorizedParties)
}

func signIDToken(t *testing.T, provider *mockOIDCProvider, claims map[string]any) string {
	t.Helper()

	payload, err := json.Marshal(claims)
	require.NoError(t, err)

	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","kid":"testkey-0"}`))
	signingInput := header + "." + base64.RawURLEncoding.EncodeToString(payload)
	hash := sha256.Sum256([]byte(signingInput))
	signature, err := rsa.SignPKCS1v15(rand.Reader, provider.privKey, crypto.SHA256, hash[:])
	require.NoError(t, err)

	return signingInput + "." + base64.RawURLEncoding.EncodeToString(signature)
}

func TestBearerAuthenticator_Authenticate(t *testing.T) {
	oidcProvider, providerURL, closePort := startMockProvider(t)
	defer closePort()

	otherKey, err := rsa.GenerateKey(rand.Reader, 2048)
	require.NoError(t, err)
	otherKeyProvider := newMockOIDCProvider(providerURL, otherKey)

	authorizedParties := []string{testAuthorizedParty, testOtherAuthorizedParty}

	bearer, err := newTestBearerAuthenticator(t, &Config{
		AuthSource: AuthSourceOIDC,
		IssuerURL:  providerURL.String(),
		ClientID:   testClientID,
	}, authorizedParties)
	require.NoError(t, err)

	// sign returns a token in the shape Dex issues to a trusted peer of the
	// console's client.
	sign := func(provider *mockOIDCProvider, change func(claims map[string]any)) string {
		claims := map[string]any{
			"iss":  provider.issuer,
			"aud":  []string{testClientID, testAuthorizedParty},
			"sub":  "testuser",
			"name": "Test User",
			"azp":  testAuthorizedParty,
			"exp":  time.Now().Add(5 * time.Minute).Unix(),
		}

		if change != nil {
			change(claims)
		}

		return signIDToken(t, provider, claims)
	}

	tests := []struct {
		name          string
		authenticator *BearerAuthenticator
		token         string
		wantErr       bool
	}{
		{
			name:          "authorized party on the list, with Dex's audience array",
			authenticator: bearer,
			token:         sign(oidcProvider, nil),
		},
		{
			name:          "another authorized party on the list",
			authenticator: bearer,
			token: sign(oidcProvider, func(claims map[string]any) {
				claims["azp"] = testOtherAuthorizedParty
			}),
		},
		{
			name:          "authorized party not on the list",
			authenticator: bearer,
			token: sign(oidcProvider, func(claims map[string]any) {
				claims["azp"] = "unlisted-app"
			}),
			wantErr: true,
		},
		{
			name:          "no azp claim",
			authenticator: bearer,
			token: sign(oidcProvider, func(claims map[string]any) {
				delete(claims, "azp")
			}),
			wantErr: true,
		},
		{
			name:          "the console's client id as the only audience",
			authenticator: bearer,
			token: sign(oidcProvider, func(claims map[string]any) {
				claims["aud"] = testClientID
			}),
		},
		{
			name:          "audience array without the console's client id",
			authenticator: bearer,
			token: sign(oidcProvider, func(claims map[string]any) {
				claims["aud"] = []string{"other-client", testAuthorizedParty}
			}),
			wantErr: true,
		},
		{
			name:          "expired",
			authenticator: bearer,
			token: sign(oidcProvider, func(claims map[string]any) {
				claims["exp"] = time.Now().Add(-time.Minute).Unix()
			}),
			wantErr: true,
		},
		{
			name:          "signed by another key",
			authenticator: bearer,
			token:         sign(otherKeyProvider, nil),
			wantErr:       true,
		},
		{
			name:          "no sub claim",
			authenticator: bearer,
			token: sign(oidcProvider, func(claims map[string]any) {
				delete(claims, "sub")
			}),
			wantErr: true,
		},
		{
			name:          "not a JWT",
			authenticator: bearer,
			token:         "not-a-jwt",
			wantErr:       true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := tt.authenticator.Authenticate(context.Background(), tt.token)
			if tt.wantErr {
				require.Error(t, err)
				require.Nil(t, got)
				return
			}

			require.NoError(t, err)
			require.Equal(t, &auth.User{
				ID:       "testuser",
				Username: "Test User",
				Token:    tt.token,
			}, got)
		})
	}
}

func TestNewBearerAuthenticator_AuthorizedParties(t *testing.T) {
	_, providerURL, closePort := startMockProvider(t)
	defer closePort()

	tests := []struct {
		name              string
		authorizedParties []string
	}{
		{name: "nil"},
		{name: "empty", authorizedParties: []string{}},
		{name: "an empty entry", authorizedParties: []string{testAuthorizedParty, ""}},
		{name: "a blank entry", authorizedParties: []string{" "}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := newTestBearerAuthenticator(t, &Config{
				AuthSource: AuthSourceOIDC,
				IssuerURL:  providerURL.String(),
				ClientID:   testClientID,
			}, tt.authorizedParties)
			require.Error(t, err)
		})
	}
}

func TestNewBearerAuthenticator_NilAuthenticator(t *testing.T) {
	_, err := NewBearerAuthenticator(nil, []string{testAuthorizedParty})
	require.Error(t, err)
}

func TestNewBearerAuthenticator_OpenShiftAuthSource(t *testing.T) {
	p := &mockOpenShiftProvider{}

	s := httptest.NewServer(http.HandlerFunc(p.handleDiscovery))
	defer s.Close()
	p.issuer = s.URL

	_, err := newTestBearerAuthenticator(t, &Config{
		AuthSource: AuthSourceOpenShift,
		IssuerURL:  p.issuer,
		ClientID:   testClientID,
	}, []string{testAuthorizedParty})
	require.Error(t, err)
}
