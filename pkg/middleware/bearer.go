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

// WithBearerAuth returns a middleware that authenticates a request carrying a
// bearer token with bearer, and hands every other request to the middleware
// that cookieAuth builds. A request whose token bearer accepts skips the CSRF
// check and reads no cookie, because a browser never attaches a bearer token
// on its own. A request whose token bearer rejects gets 401, even when it also
// carries a session cookie, so that a client with an expired token knows to
// refresh it.
func WithBearerAuth(bearer BearerAuthenticator, cookieAuth func(http.HandlerFunc) http.HandlerFunc) func(http.HandlerFunc) http.HandlerFunc {
	return func(h http.HandlerFunc) http.HandlerFunc {
		cookieAuthHandler := cookieAuth(h)

		return func(w http.ResponseWriter, r *http.Request) {
			rawIDToken, ok := bearerToken(r)
			if !ok {
				cookieAuthHandler(w, r)
				return
			}

			user, err := bearer.Authenticate(r.Context(), rawIDToken)
			if err != nil {
				klog.V(4).Infof("bearer authentication failed: %v", err)
				w.WriteHeader(http.StatusUnauthorized)
				return
			}

			r.Header.Set("Authorization", fmt.Sprintf("Bearer %s", user.Token))
			ctx := context.WithValue(r.Context(), auth.UserContextKey, user)
			h(w, r.WithContext(ctx))
		}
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
