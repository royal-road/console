package oauth2

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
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

	otherClientBearer, err := newTestBearerAuthenticator(t, &Config{
		AuthSource: AuthSourceOIDC,
		IssuerURL:  providerURL.String(),
		ClientID:   "other-client",
	}, authorizedParties)
	require.NoError(t, err)

	emptyPartyBearer, err := newTestBearerAuthenticator(t, &Config{
		AuthSource: AuthSourceOIDC,
		IssuerURL:  providerURL.String(),
		ClientID:   testClientID,
	}, []string{""})
	require.NoError(t, err)

	sign := func(provider *mockOIDCProvider, change func(claims map[string]any)) string {
		claims := map[string]any{
			"sub":  "testuser",
			"name": "Test User",
			"azp":  testAuthorizedParty,
			"exp":  time.Now().Add(5 * time.Minute).Unix(),
		}

		if change != nil {
			change(claims)
		}

		payload, err := json.Marshal(claims)
		require.NoError(t, err)

		return provider.signPayload(string(payload))
	}

	tests := []struct {
		name          string
		authenticator *BearerAuthenticator
		token         string
		wantErr       bool
	}{
		{
			name:          "authorized party on the list",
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
			name:          "no azp claim and an empty authorized party on the list",
			authenticator: emptyPartyBearer,
			token: sign(oidcProvider, func(claims map[string]any) {
				delete(claims, "azp")
			}),
			wantErr: true,
		},
		{
			name:          "wrong audience",
			authenticator: otherClientBearer,
			token:         sign(oidcProvider, nil),
			wantErr:       true,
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
