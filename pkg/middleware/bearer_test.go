package middleware

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"testing"

	"github.com/openshift/console/pkg/auth"
	"github.com/openshift/console/pkg/auth/csrfverifier"
)

const (
	acceptedIDToken = "accepted-id-token"
	rejectedIDToken = "rejected-id-token"
)

type fakeBearerAuthenticator struct {
	receivedTokens []string
}

func (f *fakeBearerAuthenticator) Authenticate(_ context.Context, rawIDToken string) (*auth.User, error) {
	f.receivedTokens = append(f.receivedTokens, rawIDToken)

	if rawIDToken != acceptedIDToken {
		return nil, errors.New("token rejected")
	}

	return &auth.User{ID: "bearer-user-id", Username: "bearer-user", Token: rawIDToken}, nil
}

type sessionAuthenticator struct {
	auth.Authenticator
	user *auth.User
}

func (s sessionAuthenticator) Authenticate(http.ResponseWriter, *http.Request) (*auth.User, error) {
	if s.user == nil {
		return nil, errors.New("no session")
	}

	return s.user, nil
}

func TestWithBearerAuth(t *testing.T) {
	bearerUser := &auth.User{ID: "bearer-user-id", Username: "bearer-user", Token: acceptedIDToken}
	sessionUser := &auth.User{ID: "session-user-id", Username: "session-user", Token: "session-id-token"}

	tests := []struct {
		name          string
		method        string
		authorization string
		session       *auth.User
		wantStatus    int
		// wantUser is the user h sees. It is nil when h must not run.
		wantUser *auth.User
		// wantAuthorization is the Authorization header h sees.
		wantAuthorization string
		// wantReceivedTokens are the tokens the bearer authenticator must be asked about.
		wantReceivedTokens []string
	}{
		{
			name:               "accepted bearer on a POST without a CSRF token",
			method:             http.MethodPost,
			authorization:      "Bearer " + acceptedIDToken,
			wantStatus:         http.StatusOK,
			wantUser:           bearerUser,
			wantAuthorization:  "Bearer " + acceptedIDToken,
			wantReceivedTokens: []string{acceptedIDToken},
		},
		{
			name:               "accepted bearer wins over a session",
			method:             http.MethodGet,
			authorization:      "Bearer " + acceptedIDToken,
			session:            sessionUser,
			wantStatus:         http.StatusOK,
			wantUser:           bearerUser,
			wantAuthorization:  "Bearer " + acceptedIDToken,
			wantReceivedTokens: []string{acceptedIDToken},
		},
		{
			name:               "lower-case scheme",
			method:             http.MethodPost,
			authorization:      "bearer " + acceptedIDToken,
			wantStatus:         http.StatusOK,
			wantUser:           bearerUser,
			wantAuthorization:  "Bearer " + acceptedIDToken,
			wantReceivedTokens: []string{acceptedIDToken},
		},
		{
			name:               "rejected bearer with a session",
			method:             http.MethodGet,
			authorization:      "Bearer " + rejectedIDToken,
			session:            sessionUser,
			wantStatus:         http.StatusUnauthorized,
			wantReceivedTokens: []string{rejectedIDToken},
		},
		{
			name:               "rejected bearer on a POST with a session",
			method:             http.MethodPost,
			authorization:      "Bearer " + rejectedIDToken,
			session:            sessionUser,
			wantStatus:         http.StatusUnauthorized,
			wantReceivedTokens: []string{rejectedIDToken},
		},
		{
			name:               "rejected bearer on a POST without a session",
			method:             http.MethodPost,
			authorization:      "Bearer " + rejectedIDToken,
			wantStatus:         http.StatusUnauthorized,
			wantReceivedTokens: []string{rejectedIDToken},
		},
		{
			name:               "rejected bearer without a session",
			method:             http.MethodGet,
			authorization:      "Bearer " + rejectedIDToken,
			wantStatus:         http.StatusUnauthorized,
			wantReceivedTokens: []string{rejectedIDToken},
		},
		{
			name:              "no Authorization header",
			method:            http.MethodGet,
			session:           sessionUser,
			wantStatus:        http.StatusOK,
			wantUser:          sessionUser,
			wantAuthorization: "Bearer " + sessionUser.Token,
		},
		{
			name:       "no Authorization header on a POST still needs a CSRF token",
			method:     http.MethodPost,
			session:    sessionUser,
			wantStatus: http.StatusForbidden,
		},
		{
			name:              "Basic scheme",
			method:            http.MethodGet,
			authorization:     "Basic " + acceptedIDToken,
			session:           sessionUser,
			wantStatus:        http.StatusOK,
			wantUser:          sessionUser,
			wantAuthorization: "Bearer " + sessionUser.Token,
		},
		{
			name:              "empty token",
			method:            http.MethodGet,
			authorization:     "Bearer ",
			session:           sessionUser,
			wantStatus:        http.StatusOK,
			wantUser:          sessionUser,
			wantAuthorization: "Bearer " + sessionUser.Token,
		},
		{
			name:              "scheme without a token",
			method:            http.MethodGet,
			authorization:     "Bearer",
			session:           sessionUser,
			wantStatus:        http.StatusOK,
			wantUser:          sessionUser,
			wantAuthorization: "Bearer " + sessionUser.Token,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var gotUser *auth.User
			var gotAuthorization string
			h := func(w http.ResponseWriter, r *http.Request) {
				gotUser = auth.GetUserFromRequestContext(r)
				gotAuthorization = r.Header.Get("Authorization")
				w.WriteHeader(http.StatusOK)
			}

			bearer := &fakeBearerAuthenticator{}
			csrfVerifier := csrfverifier.NewCSRFVerifier([]*url.URL{{Scheme: "https", Host: "console.example.com"}}, true)
			cookieAuth := func(h http.HandlerFunc) http.HandlerFunc {
				return AuthMiddleware(sessionAuthenticator{user: tt.session}, csrfVerifier, h)
			}
			handler := WithBearerAuth(bearer, cookieAuth)(h)

			req := httptest.NewRequest(tt.method, "/api/kubernetes/version", nil)
			if tt.authorization != "" {
				req.Header.Set("Authorization", tt.authorization)
			}

			rr := httptest.NewRecorder()
			handler.ServeHTTP(rr, req)

			if rr.Code != tt.wantStatus {
				t.Errorf("status = %d, want %d", rr.Code, tt.wantStatus)
			}

			if !reflect.DeepEqual(gotUser, tt.wantUser) {
				t.Errorf("user seen by the handler = %+v, want %+v", gotUser, tt.wantUser)
			}

			if gotAuthorization != tt.wantAuthorization {
				t.Errorf("Authorization seen by the handler = %q, want %q", gotAuthorization, tt.wantAuthorization)
			}

			if !reflect.DeepEqual(bearer.receivedTokens, tt.wantReceivedTokens) {
				t.Errorf("tokens sent to the bearer authenticator = %q, want %q", bearer.receivedTokens, tt.wantReceivedTokens)
			}

			if cookies := rr.Header().Values("Set-Cookie"); len(cookies) != 0 {
				t.Errorf("Set-Cookie = %q, want none", cookies)
			}
		})
	}
}
