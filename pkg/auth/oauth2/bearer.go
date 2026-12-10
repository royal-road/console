package oauth2

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/openshift/console/pkg/auth"
	"github.com/openshift/console/pkg/auth/sessions"
)

// BearerAuthenticator authenticates a client that presents an ID token itself,
// instead of a session cookie. The token must pass the verification the bridge
// applies to its own session ID tokens, and must have been issued to one of the
// authorized parties.
type BearerAuthenticator struct {
	verify            sessions.IDTokenVerifier
	authorizedParties map[string]struct{}
}

type bearerClaims struct {
	Subject         string `json:"sub"`
	Name            string `json:"name"`
	AuthorizedParty string `json:"azp"`
}

// NewBearerAuthenticator returns a BearerAuthenticator that verifies ID tokens
// the way authenticator verifies the ID tokens of its sessions, and accepts
// those whose azp claim is one of authorizedParties. It supports the OIDC auth
// source only, and needs at least one authorized party, none of them blank.
func NewBearerAuthenticator(authenticator *OAuth2Authenticator, authorizedParties []string) (*BearerAuthenticator, error) {
	if authenticator == nil {
		return nil, errors.New("bearer authentication requires an authenticator")
	}

	oidcLogin, ok := authenticator.loginMethod.(*oidcAuth)
	if !ok {
		return nil, errors.New("bearer authentication requires the OIDC auth source")
	}

	if len(authorizedParties) == 0 {
		return nil, errors.New("bearer authentication requires at least one authorized party")
	}

	bearer := &BearerAuthenticator{
		verify:            oidcLogin.verify,
		authorizedParties: make(map[string]struct{}, len(authorizedParties)),
	}

	for _, authorizedParty := range authorizedParties {
		if strings.TrimSpace(authorizedParty) == "" {
			return nil, fmt.Errorf("authorized party %q is blank", authorizedParty)
		}

		bearer.authorizedParties[authorizedParty] = struct{}{}
	}

	return bearer, nil
}

// Authenticate verifies rawIDToken and returns the user it identifies. The user
// carries the same fields as a user authenticated by a session.
func (b *BearerAuthenticator) Authenticate(ctx context.Context, rawIDToken string) (*auth.User, error) {
	idToken, err := b.verify(ctx, rawIDToken)
	if err != nil {
		return nil, err
	}

	var claims bearerClaims
	if err := idToken.Claims(&claims); err != nil {
		return nil, fmt.Errorf("parsing claims: %w", err)
	}

	if claims.Subject == "" {
		return nil, errors.New("token is missing the required claim 'sub'")
	}

	if claims.AuthorizedParty == "" {
		return nil, errors.New("token is missing the required claim 'azp'")
	}

	if _, ok := b.authorizedParties[claims.AuthorizedParty]; !ok {
		return nil, fmt.Errorf("authorized party %q may not use bearer authentication", claims.AuthorizedParty)
	}

	return &auth.User{
		ID:       claims.Subject,
		Username: claims.Name,
		Token:    rawIDToken,
	}, nil
}
