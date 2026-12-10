package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	"k8s.io/client-go/rest"

	"github.com/openshift/console/pkg/auth"
	"github.com/openshift/console/pkg/auth/csrfverifier"
	"github.com/openshift/console/pkg/proxy"
)

const (
	acceptedIDToken = "accepted-id-token"
	rejectedIDToken = "rejected-id-token"
)

type fakeBearerAuthenticator struct{}

func (fakeBearerAuthenticator) Authenticate(_ context.Context, rawIDToken string) (*auth.User, error) {
	if rawIDToken != acceptedIDToken {
		return nil, errors.New("token rejected")
	}

	return &auth.User{ID: "bearer-user-id", Username: "bearer-user", Token: rawIDToken}, nil
}

func TestHTTPHandler_BearerAuthenticator(t *testing.T) {
	var apiServerAuthorizations []string
	apiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		apiServerAuthorizations = append(apiServerAuthorizations, r.Header.Get("Authorization"))
		w.WriteHeader(http.StatusOK)
	}))
	defer apiServer.Close()

	apiServerURL, err := url.Parse(apiServer.URL)
	if err != nil {
		t.Fatal(err)
	}

	// HTTPHandler registers its metrics with the default registerer, which
	// panics on a second registration in the same process.
	defaultRegisterer := prometheus.DefaultRegisterer
	prometheus.DefaultRegisterer = prometheus.NewRegistry()
	defer func() { prometheus.DefaultRegisterer = defaultRegisterer }()

	const unreachableHost = "http://127.0.0.1:1"

	baseURL := &url.URL{Scheme: "https", Host: "console.example.com", Path: "/"}
	s := &Server{
		BaseURL:                        baseURL,
		Authenticator:                  failingAuthenticator{},
		BearerAuthenticator:            fakeBearerAuthenticator{},
		CSRFVerifier:                   csrfverifier.NewCSRFVerifier([]*url.URL{baseURL}, true),
		K8sProxyConfig:                 &proxy.Config{Endpoint: apiServerURL},
		InternalProxiedK8SClientConfig: &rest.Config{Host: unreachableHost},
		ClusterManagementProxyConfig:   &proxy.Config{Endpoint: apiServerURL},
		AuthMetrics:                    auth.NewMetrics(nil),
		PublicDir:                      t.TempDir(),
	}

	handler, err := s.HTTPHandler()
	if err != nil {
		t.Fatal(err)
	}

	tests := []struct {
		name                        string
		method                      string
		path                        string
		token                       string
		wantStatus                  int
		wantAPIServerAuthorizations []string
	}{
		{
			name:                        "Kubernetes proxy (authHandler), accepted token, POST without a CSRF token",
			method:                      http.MethodPost,
			path:                        "/api/kubernetes/api/v1/namespaces",
			token:                       acceptedIDToken,
			wantStatus:                  http.StatusOK,
			wantAPIServerAuthorizations: []string{"Bearer " + acceptedIDToken},
		},
		{
			name:       "Kubernetes proxy (authHandler), rejected token",
			method:     http.MethodPost,
			path:       "/api/kubernetes/api/v1/namespaces",
			token:      rejectedIDToken,
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:       "Kubernetes proxy (authHandler), no token",
			method:     http.MethodGet,
			path:       "/api/kubernetes/api/v1/namespaces",
			wantStatus: http.StatusUnauthorized,
		},
		{
			name:       "Helm chart verifier (authHandlerWithUser), accepted token, reaches the verifier's 405 for a GET",
			method:     http.MethodGet,
			path:       "/api/helm/verify",
			token:      acceptedIDToken,
			wantStatus: http.StatusMethodNotAllowed,
		},
		{
			name:       "Helm chart verifier (authHandlerWithUser), rejected token",
			method:     http.MethodGet,
			path:       "/api/helm/verify",
			token:      rejectedIDToken,
			wantStatus: http.StatusUnauthorized,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			apiServerAuthorizations = nil

			req := httptest.NewRequest(tt.method, tt.path, nil)
			if tt.token != "" {
				req.Header.Set("Authorization", "Bearer "+tt.token)
			}

			rr := httptest.NewRecorder()
			handler.ServeHTTP(rr, req)

			if rr.Code != tt.wantStatus {
				t.Errorf("status = %d, want %d", rr.Code, tt.wantStatus)
			}

			if !slices.Equal(apiServerAuthorizations, tt.wantAPIServerAuthorizations) {
				t.Errorf("Authorization headers at the API server = %q, want %q", apiServerAuthorizations, tt.wantAPIServerAuthorizations)
			}
		})
	}
}
