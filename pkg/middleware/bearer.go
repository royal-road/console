package middleware

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/openshift/console/pkg/auth"

	"k8s.io/klog/v2"
)

// BearerAuthenticator authenticates the ID token of an Authorization: Bearer header.
type BearerAuthenticator interface {
	Authenticate(ctx context.Context, rawIDToken string) (*auth.User, error)
}

// WithBearerAuth serves a request with h when it carries a bearer token that
// bearer accepts. It verifies no CSRF token and reads no cookie for such a
// request, because a browser does not attach an Authorization header on its own.
// Every other request, including one whose bearer token is rejected, goes to
// cookieAuth unchanged.
func WithBearerAuth(bearer BearerAuthenticator, cookieAuth http.HandlerFunc, h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		rawIDToken, ok := bearerToken(r)
		if !ok {
			cookieAuth(w, r)
			return
		}

		user, err := bearer.Authenticate(r.Context(), rawIDToken)
		if err != nil {
			klog.V(4).Infof("bearer authentication failed: %v", err)
			cookieAuth(w, r)
			return
		}

		r.Header.Set("Authorization", fmt.Sprintf("Bearer %s", user.Token))
		ctx := context.WithValue(r.Context(), auth.UserContextKey, user)
		h(w, r.WithContext(ctx))
	}
}

func bearerToken(r *http.Request) (string, bool) {
	scheme, token, _ := strings.Cut(r.Header.Get("Authorization"), " ")
	if !strings.EqualFold(scheme, "Bearer") {
		return "", false
	}

	token = strings.TrimSpace(token)
	return token, token != ""
}
