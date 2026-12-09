# Royal Road console fork changelog

Newest first. One entry per work package from `FORK.md`.

## Exec without a subprotocol ends its shell

- Core patch: when a client that opened `exec` without a WebSocket subprotocol disconnects, the bridge now sends `exit` to the shell, as it already did for the `v4`, `v5` and `base64` channel protocols. The native app's pod terminal is such a client, because NSH's `websocket` module cannot send a subprotocol. Before this, each dropped session left a shell running in the pod. The web console names `base64.channel.k8s.io` and is unaffected.
- Verified with `go test ./pkg/proxy` (the new case fails without the change), and against the dev cluster with the patched proxy in front of the running bridge: a shell whose connection closed or was cut was gone three seconds later, and one opened through the unpatched bridge was still running.

## Native app: bearer authentication

- Core patch: with `--user-auth-oidc-bearer-authorized-parties` (`BRIDGE_USER_AUTH_OIDC_BEARER_AUTHORIZED_PARTIES`, OIDC only), the bridge authenticates a request that carries `Authorization: Bearer <ID token>`. The token must pass the checks a session's ID token passes (issuer, signature, expiry, and the console's client id in `aud`), and its `azp` claim must be one of the listed client ids. Such a request skips the CSRF check and reads no cookie, because a browser does not attach that header on its own. Every other request takes the cookie path as before, including one whose token is rejected. Without the flag, behaviour is unchanged.
- The `azp` rule fits Dex's cross-client trust. A client that the console's client lists in `trustedPeers` requests the scope `audience:server:client_id:<console client id>`. Dex then issues `aud: [<console client id>, <that client>]` and `azp: <that client>`.
- The code is `pkg/auth/oauth2/bearer.go` (verification) and `pkg/middleware/bearer.go` (the header). `server.go` wraps the cookie chain only when the flag is set. `AuthMiddleware` and the `Authenticator` interface are untouched.
- Verified with `go test ./pkg/auth/... ./pkg/middleware/... ./pkg/server/... ./cmd/bridge/...`, and over HTTP against the built bridge, with a test issuer that signs tokens in Dex's shape and a stub API server behind the Kubernetes proxy. An accepted token reaches the API server on a GET and on a POST with no CSRF token. A token with another `azp`, another audience, no `azp`, no `sub`, a past expiry or a changed signature gets 401. The accepted token gets 401 when the flag is unset.
- A WebSocket upgrade that carries the header was checked the same way, with a stand-in API server that reports the headers it receives. The bridge admits the upgrade and forwards the same token upstream with no cookie. An upgrade with no credentials, another `azp` or a past expiry gets 401, and with the flag unset every upgrade gets 401.
- Not verified yet: tokens from a real Dex, kube-apiserver accepting a two-entry `aud`, and one run from the app through a bridge with the flag set to a real API server.
- `royal-road/deploy/README.md` has a section, Native app sign-in, on the two changes that turn on sign-in from the native app. Dex gets a client `console-native` with a secret, which the console's client trusts, and the bridge gets the flag above. The app is in the `royal-road/console-app` repository.
- `royal-road/dev/seed-cluster.sh` adds a Deployment, a StatefulSet, a Job, a CronJob and a Deployment that crash-loops, in `demo-workloads`. It adds no DaemonSet.

## Console polish (2026-12-05)

- Core patch: alert links open observe-plugin's Alerts page. The Overview Status card's **View alerts** and **View all N alerts**, the project dashboard's alert list, an alert's **View details**, and the notification drawer open `/observe/alerts` (`ns=<namespace>&focus=alert:<name>` for one alert) instead of the hidden `/monitoring/alerts` pages (`monitoring/utils.ts`: `OBSERVE_ALERTS_URL`, `observeAlertURL`).
- Core patch: the inventory card names what a status count counts: "5 failing" in the danger colour next to the error icon, or the status itself when a group has only one ("2 Not Ready").
- Core patch: Recent events shows the object's name before the message, and folds events with the same type, reason, object kind and namespace into the newest one, with "+N more" and the other objects listed when expanded (`groupSimilarEvents`).
- Core patch: without the OpenShift Project API, the Namespaces list starts without the Display name and Requester columns (still under Manage columns) and without the Requester filter, and shows memory in the unit that fits (GiB rather than `2,139.9 MiB`).
- Core patch: without the OpenShift Project API, Namespaces sits under Home (where Projects would be) and Nodes under Administration instead of a Compute section with only Nodes in it.
- Core patch: the Operators popover counts an operator's installations, not OLM's copies of an all-namespaces CSV ("Quay: Upgrade available", not "Quay: 101 projects upgrade available").
- Core patch: each missing i18n key is reported once per page load. COO's monitoring-console-plugin image has no `Dashboards (Perses)` in its catalog, and the nav reported it on every render.
- networking-console-plugin patch 0003: "11 annotations", each Ingress host once in the Hosts column, and the rules table grouped by host with unique row keys.
- logging-view-plugin patch 0006 and distributed-tracing-console-plugin patch 0003: Observe › Logs and Traces opened from the menu start on the window last picked on the Observe pages (`rr-observe.range` in sessionStorage) and on the console's selected namespace.
- alert-renderer: a **Silence** link while any of the rule's alerts fire (`/monitoring/silences/~new?alertname=&namespace=`), and for a rule with several alerts **Open in Observe › Alerts** over their window.
- Docs: FORK.md and `royal-road/deploy/README.md` list every plugin, the installed OpenShift and Gateway API CRDs, and the full `BRIDGE_PLUGINS` example; `monitoring-console-plugin.yaml` pins v1.1.0, the version production runs.

## Nodes list plugin tabs

- Core patch: the Nodes list page (`/k8s/cluster/nodes`) shows `console.tab` extensions with `contextId: 'nodes-list'` as tabs after a built-in Nodes tab, sorted by name. The tab is the `tab` query parameter (`?tab=<href>`), not a path segment, because `/k8s/cluster/nodes/<name>` is the Node details route; no parameter or an unknown one shows Nodes. A tab link clears the other query parameters, such as the node list's filters. A plugin tab renders in place of the node list, under the same "Nodes" header and inside an error boundary, so the list's watches and 30-second metric polling do not run; its component gets no props and owns any extra query parameters next to `tab`. Without such extensions the page renders as before, with no tab bar.
- The code is `frontend/packages/console-app/src/components/nodes/NodesListTabs.tsx` (exports `NODES_LIST_TAB_CONTEXT_ID`). `NodesPage.tsx` renames its component to `NodesTab`, places the tab bar between the header and the list, and exports a `NodesPage` that wraps it. The SDK's `NavTab` docs list the new context ID.

## Unified Observe: profiles

- trace-federator serves profiles from Pyroscope for observe-plugin's Profiles tab: `GET /profiles/{namespace}/scopes` and `POST /profiles/{namespace}/{method}` for `SelectMergeStacktraces`, `SelectSeries`, `Diff`, `Series`, `LabelNames` and `LabelValues`, passed to Pyroscope's Connect API.
  - Access: `get pods` in the namespace, checked with the viewer's token (SelfSubjectAccessReview, cached 60 s). No new ClusterRole.
  - Every selector must name the namespace, or a service `profiles.legacyServices` lists for it (profiles from before the `namespace` label).
  - Requests are rebuilt from typed structs with limits on window, `maxNodes` and points. Errors are Connect-shaped `{code, message}`.
  - Rules, limits and errors: [the federator README](trace-federator/README.md#profiles).
  - Tested against a fake Pyroscope and, read-only, against production Pyroscope 2.4.4 through a port-forward.
- `royal-road/deploy/tracing`: `20-config.yaml` gains the `profiles` block (`legacyServices: royal-road: [royalroad.website]`); the README covers the Pyroscope NetworkPolicy entry the federator needs, access and rollback.

## Cmd+K search palette

- Core patch: Cmd+K on macOS, or Ctrl+K elsewhere, opens a search dialog at the top of any console page. A search button at the right end of the masthead toolbar, after the user menu, opens the same dialog. The button stays visible when the masthead stacks below 768px. The dialog finds sidebar pages from every perspective, resource types from API discovery, and namespaces, which it calls projects when the Project API exists. Enter or a click opens the result, and a page from another perspective switches to that perspective. Typing a kind or a short name, such as `pod` or `svc`, lists that resource first: the group with the best match comes first, and groups with equal matches keep the order pages, resource types, namespaces. A resource type with a sidebar page in the active perspective appears only as that page, and a type whose sidebar section is hidden by a feature flag still appears as a resource type. Arrow keys move through the results, and Escape closes the dialog.
- Choosing a namespace takes the namespace dropdown's steps. It removes the `project-name` query first, so the namespace change starts from the cleaned URL. It then calls the `onNamespaceChange` handler of the mounted `NamespaceBar` and sets the active namespace. Pages that pass their own handler, such as Helm release details, Topology and project details, therefore open the page they choose for the new namespace. While the mounted namespace bar is disabled, as on the Helm rollback form, the dialog lists no namespaces. Pages whose bar has no handler, and pages without a bar, get the generic rewrite of the namespace in the URL. A bar registers in a layout effect, so a page that Suspense hides while the next route loads stops handling the choice.
- The shortcut does nothing inside the web terminal or a code editor, while the key repeats from being held down, or while another modal is open. A modal is any element with `aria-modal="true"` outside a `hidden` element, which covers PatternFly modals and skips a collapsed drawer that keeps a focus-trapped panel. The shortcut listens once, in the capture phase on `window`, so a page's own key handler cannot cancel it first. The dialog ships in the main bundle with the masthead, not as a separate chunk.
- The code lives in `frontend/packages/console-app/src/components/command-palette/`. Outside that directory the patch adds an import and a `ToolbarItem` holding `<CommandPalette />` to `masthead-toolbar.tsx`, an import and the line `useRegisterNamespaceBar(onNamespaceChange, isDisabled);` to `NamespaceBarDropdowns` in `namespace-bar.tsx`, and the generated `console-app.json` keys. A separate core patch makes Topology's list view ignore keys pressed with Ctrl, Cmd or Alt: it took any K as "select previous" and cancelled the event, so Ctrl+K also moved the selection and, depending on listener order, did not open the dialog.
- Verified with `yarn test packages/console-app/src/components/command-palette` (76 tests in 7 suites: search ranking, the shortcut rule, the page, resource-type and namespace builders, RTL tests of the dialog, and namespace selection against the real namespace context, the real `NamespaceBar` and a browser router), the 12 existing specs that reference `NamespaceBar` or `NamespacedPage` (50 tests), `yarn eslint` on every changed file, `tsc --noEmit -p tsconfig.json` for the frontend, and `yarn i18n`, which left the keys unchanged. `yarn check-cycles` reports no import cycles.
- Verified in a browser on kind (`kind-up.sh`, bridge off-cluster with `networking-console-plugin` from `ghcr.io/royal-road/networking-console-plugin:main` in `BRIDGE_PLUGINS`). The button shows at 1280px and at 700px. The networking plugin's Services page is listed under Networking, which shows that dynamic plugin pages are included. `pod`, `svc` and `cephblockpool` list Pods, Services and CephBlockPools first. Choosing a namespace from Helm release details opens `/helm/ns/<namespace>`, from `/project-details/all-namespaces?project-name=helm` opens `/project-details/ns/<namespace>`, and from the Nodes page keeps the path and switches the namespace. The Helm rollback form lists no namespaces. Cmd+K does nothing over the About dialog. Two checks ran only on the build before the review fixes: a Developer-perspective page switches the perspective, and Cmd+K does nothing in the YAML editor. The web terminal exclusion is covered by Jest only, because the kind cluster has no web terminal.
- `NamespaceBar` is public dynamic plugin SDK API (`core-api.ts`). Its export and props are unchanged; bars that plugins render now register with the dialog too, so the dialog calls their `onNamespaceChange` as well.
- Known limits: namespaces load when the dialog opens. In the browser, Enter pressed right after typing a namespace name once did nothing and worked on the second press; loading is the likely cause, not confirmed. Tab moves focus into the result list, and the highlighted result does not set `aria-selected`. Favorites from the sidebar are not searched. On a page whose handler navigates, such as Helm, one choice can add two identical history entries; the namespace dropdown calls the handler and then sets the namespace in the same order, so it adds them too. Topology and Helm forms keep a `project-name` query after a choice, because their handlers build the URL from the query they read before the palette removed it; the dropdown removes it last and, judging from its code (not tested), returns to the previous path there instead. The browser checks above ran before the last three review fixes (group order, layout-effect registration, hidden modals), which Jest covers.

## Dev cluster on Apple containers

- `royal-road/dev/container-cluster-up.sh` builds the verification cluster on macOS with Apple's `container cluster` (apple/container 1.7.1, kubeadm on the plugin's default `kindest/node` v1.35.5 image; kind's v1.36.4 and v1.37.0 images fail `kubeadm init` under the plugin), and `DEV_CLUSTER=container-cluster` points `run-bridge.sh` at it. A stopped cluster cannot be restarted, so after a reboot the script deletes it, creates it again and seeds it. `seed-cluster.sh` now holds the CRDs, the `console-dev` ServiceAccount and the Helm releases, so `kind-up.sh` and `container-cluster-up.sh` seed the same cluster contents. A re-run gives each Helm release only the revisions it lacks, and first clears a release that a killed run left `pending-install` (uninstall) or `pending-upgrade` (rollback), which would otherwise fail every later upgrade.
- Core patch: off-cluster, the bridge's anonymous API client (user settings, Knative, auth metrics) ignored `--k8s-mode-off-cluster-skip-verify-tls` and failed with x509 errors. `rest.AnonymousClientConfig` drops a custom `Transport`, so the internal client config now sets `TLSClientConfig.Insecure` instead. `run-bridge.sh` no longer sets `SSL_CERT_FILE`, which Go ignores on macOS. Candidate for upstream.
- Verified on kind 0.33.0 (Kubernetes 1.37.0, macOS, OrbStack), with the first version of `seed-cluster.sh` (before the per-release revision loop): a fresh `kind-up.sh` and a re-run both leave 108 Helm release secrets; the unpatched bridge returns 502 `x509: "kube-apiserver" certificate is not trusted` for user settings, and the patched bridge reaches the API server; health, Kubernetes version, Helm releases and the main bundle work. Verified on apple/container 1.7.1 (Kubernetes v1.35.5): on a newly created cluster, the seed leaves all 18 demo releases in `helm-a`, `helm-b` and `helm-c` at revision 6. The patched bridge answers `GET /api/console/user-settings` with 404 for the missing ConfigMap, not 502 with an x509 error, and the console lists the seeded Deployments. User settings stay in the browser, because the seed does not create the `openshift-console-user-settings` namespace from `royal-road/deploy/user-settings.yaml`. The stopped-cluster path was checked only with a stub `container` command. The current seed loop ran on kind (Linux) with `HELM_RELEASES=2 HELM_UPGRADES=3`: a fresh seed leaves all six releases at revision 4, and a re-run runs no upgrades. A release made `pending-upgrade` and one made `pending-install` by killing `helm` mid-command (on which a plain `helm upgrade` fails with "another operation is in progress"), plus an uninstalled one, all end `deployed` after one re-run, and a further re-run changes nothing.

## Unified Observe: traces and alerts

- monitoring-plugin patch `0006-hide-alerting-nav-item.patch`: observe-plugin's Observe › Alerts replaces the admin Observe › Alerting menu item. Every alert, rule and silence route stays, so links into the upstream pages keep working. Metrics takes Alerting's old anchor; Alerts anchors before Metrics, else Logs, else Traces. The console's own sort gives Overview, Explorer, Dashboards (Perses), Alerts, Metrics, Logs, Traces, Targets for all 325 load orders over the 31 plugin subsets. Roll it out together with an observe-plugin that has the Alerts item, and roll it back with it.
- trace-federator: `/api/search` accepts `slices=N` (1 to 24). Stores return their most recent matches, so a search over a busy hour returned traces from its last minutes only. With `slices`, each store searches N equal windows with limit `ceil(limit/N)`, and the results are merged, de-duplicated by trace ID and sorted newest first. Without it nothing changes. Observe's trace scatter sends `slices=12`.
- Deploy README, Observe plugin: the alert, silence and trace paths observe-plugin reads through, all served already, and what the tenancy silence path must enforce for namespace-scoped Acknowledge. The rollback now includes patch 0006.

## Readable Discord alerts

- `royal-road/alert-renderer/`: a Rust Alertmanager webhook receiver. For each notification it posts Discord embeds instead of the `label = value` list and the vmalert pod-IP link:
  - one embed per rule, with severity (from the rule's label) and colour, summary and description;
  - identifying labels as inline fields; of the scrape labels only `job` is kept, in the footer;
  - since/lasted and the rule's condition;
  - grouped alerts listed one per line, each by what sets it apart and linked to its Observe tab;
  - a link to the workload's Observe tab (`focus=alert:`, window from 30 minutes before), the namespace's Observe tab when only `namespace` is present, or Observe › Overview;
  - a PNG chart of the rule. The expression comes from vmalert, the data from vmselect. A top-level comparison becomes a threshold line (a dashed series for vector-vs-vector), the alert's own series are coloured and the firing interval is shaded.

  It is drawn in-process with tiny-skia and an embedded font. The message still goes out without the chart when anything fails. The image is `FROM scratch` with one static musl binary (3.4 MB). Unit tests cover the expression planner over all 329 production rule expressions, labels, links, embeds and Discord limits, and the chart. `dev/e2e.sh` runs the binary over HTTP against fake vmalert, vmselect and Discord. `.github/workflows/royal-road-alert-renderer.yml` pushes `ghcr.io/royal-road/alert-renderer`.
- `royal-road/deploy/alert-renderer/`: Deployment, Service and NetworkPolicy in `openshift-monitoring`, reusing Secret `alertmanager-discord-webhook`, and the receiver change for the infrastructure repository (not applied).

## Unified Observe

- observe-plugin (royal-road/console-plugins, `plugins/observe/`) turns the separate observability pages into one place to investigate a workload: Observe › Overview and Explorer, an Observe tab on Deployments, StatefulSets, DaemonSets, Pods and Namespaces, a Logs tab on Deployments, StatefulSets and DaemonSets, and alert actions. Alerts, metrics, logs, Sentry errors and rollouts are scoped to the workload and share one time window carried in the URL (`from`/`to`). This fork carries the pieces around it.
- monitoring-plugin patch `0003-read-time-window-from-query-browser-url.patch`: Metrics (admin and developer) reads optional `from`/`to` (epoch ms) into the graph's span and end time, so links open at the incident's window. A zoom pushes the zoomed window to the URL, so Back returns to the previous one; choosing a span (the current one included) or Reset zoom removes `from`/`to` and returns to the live graph. Without the parameters nothing changes.
- monitoring-plugin patch `0004-hide-legacy-dashboards-nav-item.patch`: the legacy Observe › Dashboards menu item is gone (the route stays), so Dashboards (Perses) is the only Dashboards entry. Targets and Metrics lose their anchor on the removed item and get new ones (Metrics' `alerts` becomes `alerting`); patch 0005 below sets the final menu order.
- Observe menu order: monitoring-plugin patch `0005-place-items-in-observe-order.patch`, logging-view-plugin patch `0005-place-logs-in-observe-order.patch` and distributed-tracing-console-plugin patch `0002-place-traces-in-observe-order.patch` give Alerting, Targets, Logs and Traces anchors. The console loads plugins in parallel and keeps unanchored menu items in load order, so the menu changed between page loads, and Traces could head it. Dashboards (Perses) is now the only item without an anchor, and the menu reads Overview, Explorer, Dashboards (Perses), Alerting, Metrics, Logs, Traces, Targets in every load order. When some of these plugins are missing, the rest keep that order.
- Core patch: the topology side panel's Observe section links to the workload's Observe tab ("Open Observe tab", `/k8s/ns/<ns>/<plural>/<name>/observe`) instead of the legacy dashboard `dashboard-k8s-resources-workloads-namespace`, which this cluster doesn't have.
- `royal-road/deploy/observe-plugin.yaml` (static plugin, plain HTTP 8080) and its ConsolePlugin in `consoleplugins.yaml`. README "Observe plugin": what it adds, the proxies it reads through (logging-view-plugin's required, sentry-plugin's backend optional), the observability plugin set with `BRIDGE_PLUGINS` entries (sentry-plugin now listed), deploy order and rollback.
- Lightspeed: Sentry issue links carry the workload (`?namespace=&kind=&name=`), taken from the question or resolved from the issue's `server_name` pod to its owner with the Kubernetes tools; answers about a workload link to its Observe tab.
- Verified: all four monitoring-plugin patches apply to the pinned commit and the image builds (`docker build`); `tsc --noEmit`, ESLint and the Go tests pass on the patched source. In the browser (bridge off-cluster against kube-apiserver v1.36.6, Prometheus, the patched plugin and monitoring-console-plugin v1.0.0), Metrics with `from`/`to` queried exactly that range and did not poll, zoom pushed the zoomed window (Back and Forward moved between it and the link's window), choosing a span (also the link's own 1h) and Reset zoom returned to live and removed `from`/`to`, the developer Metrics page did the same, and the Observe menu kept Alerting, Metrics, Dashboards (Perses), Targets in that order with and without Perses (before patch 0005); `/monitoring/dashboards` still opens. Jest covers the topology link for each workload kind and the `from`/`to` parser. The manifests pass `kubectl apply --dry-run=server`.

## Traces: federated trace stores and the distributed-tracing plugin

- `royal-road/trace-federator/`: a standard-library Go service that serves the Tempo HTTP API across several trace stores:
  - stores: Tempo-compatible (VictoriaTraces `/select/tempo`), SigNoz (v5 query API) and Sentry (span APIs);
  - search: unioned by trace ID, newest first;
  - trace by ID: merged, spans deduplicated by span ID by store priority, each resource tagged `federation.store`;
  - tags and values: unioned;
  - per-store timeouts, with partial results reported in `X-Federation-Status`;
  - Prometheus metrics.

  It also serves the plugin's backend API (`list-tempo-resources`, `/proxy/...`), so the plugin needs no Go backend. Unit tests cover the TraceQL subset parser, the SigNoz and Sentry translations, merging, timeouts and access scoping. `.github/workflows/royal-road-trace-federator.yml` pushes `ghcr.io/royal-road/trace-federator`.
- Access control uses SelfSubjectAccessReviews with the user's forwarded token:
  - per-store `get` on the virtual resource `traces.tracing.royalroad.com`;
  - for Sentry, the new cluster-scoped CRD `SentryProjectBinding` (`royal-road/deploy/crds/observability.royalroad.com_sentryprojectbindings.yaml`). It links Sentry projects and environments to namespaces or workloads; users see a project if they can `get` a bound target. sentry-plugin (royal-road/console-plugins) uses the same bindings for its Sentry tab and writes them through its link form, so they are the one place that says which workload reports to which project.
- `royal-road/plugins/distributed-tracing-console-plugin/` builds openshift/distributed-tracing-console-plugin `main` (pinned), frontend only, with one patch: the per-store status warning, preselecting the first instance, and a no-access empty state. `.github/workflows/royal-road-distributed-tracing-plugin.yml` pushes the image.
- `royal-road/deploy/tracing/`: namespace, RBAC (`trace-reader`), config, Deployments, ConsolePlugin, NetworkPolicies, a `BRIDGE_PLUGIN_PROXY` helper, and an example binding.
- Verified on kind against two VictoriaTraces instances, the real SigNoz and Sentry (read-only), and a dead store: a trace merged from four stores, the partial-result warning, and Sentry and store scoping for a limited user.

## Kubernetes update hints on the Overview

- Core patch: bridge flag `--kubernetes-release-info-url` (`BRIDGE_KUBERNETES_RELEASE_INFO_URL`, default empty: off, unchanged upstream behaviour). The bridge fetches an endoflife.date-style release list at start and every 12 hours (`pkg/kubernetesreleases`), keeps the last good copy on failure, and serves it normalised at `/api/console/kubernetes-releases` (404 when off, 503 before the first fetch). Go unit tests.
- Core patch: the Overview Details card shows an "Update available" item under **Kubernetes version** with the latest patch of the cluster's minor, the latest release when its minor is newer, and the minor's end-of-life date, with a warning icon within 30 days of it and a danger icon after it. Hidden when the feature is off or the version can't be parsed. Jest tests.
- `royal-road/deploy/console-deployment-patch.yaml` sets the URL to `https://endoflife.date/api/kubernetes.json`; `royal-road/deploy/README.md` ("Kubernetes update hints") covers egress and turning it off.

## Sessions survive console rollouts

- Core patch: bridge flag `--session-secret-namespace` (`BRIDGE_SESSION_SECRET_NAMESPACE`, `session.sessionSecretNamespace` in the config file; OIDC only). Each login session is written to its own Secret in that namespace and loaded from it on a memory miss, so a restart, rollout or another replica no longer signs users out. The Secret is authoritative: a login or token refresh reaches memory and cookies only after its Secret write succeeds, and a session without a Secret is logged out; replicas re-read it before refreshing a token, so a logout reaches them by their next refresh, and a refresh token cookie without its session cookie never refreshes. The Secret client has its own 50 QPS limit (client-go's default is 5). Within a Pod, loads, token updates and logouts of one session are serialised by a per-session lock, and API calls never hold the global session lock. The session cookie loses its Pod-name suffix when this is on. Unset, behaviour is unchanged.
- `royal-road/deploy/session-store.yaml`: the `console-sessions` namespace and a Role for the console ServiceAccount; `console-deployment-patch.yaml` sets the env var. README "Session store" covers token storage, pruning, the one-time sign-out on the first rollout, and rollback.
- Go tests with the fake clientset: restart, refresh-token lookup after restart, token rotation, logout (on another replica, replayed with only the refresh cookie, and racing a refresh or a cold load on the same Pod), failed Secret create, update and delete, concurrent refreshes on two replicas, a hung Secret update not blocking other users, pruning, cookie names, flag validation.

## Fix: empty graphs on platform alert details

- Observe › Alerting › alert details showed "No datapoints found" for most platform alerts although the query returned data. The graph drops series whose labels differ from the alert's. Platform rules set `prometheus: openshift-monitoring/k8s` (the plugin reads it for Source: Platform), while vmagent writes its own `prometheus` external label on every series. vmalert keeps the series' value on the alert as `exported_prometheus`. monitoring-plugin patch `0002-match-exported-labels-in-alert-graph.patch` also accepts a series whose label matches the alert's `exported_<label>`. With Prometheus, alerts carry no `exported_*` labels, so nothing changes there.

## Web Terminal on Kubernetes

- `royal-road/deploy/web-terminal/` installs the DevWorkspace Operator (v1.1.0) and the Web Terminal Operator (1.18.0, the only public build) through OLM from their own index images, pinned by digest, with `installPlanApproval: Manual`. Neither is in the operatorhub.io catalog. cert-manager stands in for the OpenShift service CA. The README covers apply order, RBAC, resources and idle timeout, known issues and rollback.
- DWO serves the console's `routingClass: web-terminal` only on OpenShift. `royal-road/web-terminal-routing/` is an external DevWorkspaceRouting solver for `web-terminal-k8s`: a Service, a cert-manager serving certificate mounted at `/var/serving-cert/`, and an https URL, as DWO's cluster-TLS solver does on OpenShift. CI: `.github/workflows/royal-road-web-terminal-routing.yml` pushes `ghcr.io/royal-road/web-terminal-routing`.
- Core patch: bridge flag `--web-terminal-routing-class` (`BRIDGE_WEB_TERMINAL_ROUTING_CLASS`, default `web-terminal`) sets the class the frontend puts on new terminals.
- Core patch: the terminal setup form lists Namespaces, creates Namespaces and searches Namespaces for an existing terminal when the OpenShift project API is absent. Before, the namespace dropdown showed "Error loading".
- Needs an API server change: with the legacy `--oidc-*` flags OIDC users have no UID, which DWO and the exec container require. The README gives the equivalent `AuthenticationConfiguration` with `uid` mapped to `sub`.
- Verified on kind (Kubernetes 1.36.1, OLM v0.46.0, cert-manager v1.21.3, Dex with the structured authentication config, bridge in-cluster with OIDC): a cluster-admin and a namespace-scoped user each opened a terminal and ran `kubectl` as themselves; other users and cluster-admins are refused another user's terminal; idle stop, restart, deletion and the rollback steps work.
## Lightspeed: Sentry tools

- `royal-road/deploy/lightspeed/55-sentry-mcp.yaml`: getsentry's Sentry MCP server, so the assistant can read Sentry issues and events next to the cluster state ("why is my-app erroring?"). It runs with one read-only service token (internal integration: `org:read`, `project:read`, `event:read`) from the Secret `lightspeed-sentry`, only the server's read-only `inspect` skill, and only 8 of its tools. OLS authenticates with an API key file; NetworkPolicies admit only OLS and allow egress only to sentry-web. Lightspeed users (cluster-admins by default) all see the same Sentry data; the README records that access model.
- `royal-road/plugins/sentry-mcp/`: the image. `@sentry/mcp-server` 0.49.0 speaks stdio only, so `supergateway` 4.2.2 serves it over streamable HTTP; both pinned in `package-lock.json`. `.github/workflows/royal-road-sentry-mcp.yml` pushes `ghcr.io/royal-road/sentry-mcp`.
- `40-ols-config.yaml` adds the `sentry` MCP server and a system-prompt paragraph on combining workload state with Sentry issues. `42-ols.yaml` mounts the API key from an optional volume: without the Secret OLS runs as before.
- Verified on kind against the real self-hosted Sentry and GPUStack: tool calls, real issue titles in the console chat, API key, NetworkPolicies.

## Lightspeed documentation (BYOK RAG)

- Cloudflare developer docs (CC BY 4.0, attribution in the image's `/SOURCES.md`) for the products the zones use or are evaluating, linked to developers.cloudflare.com. Unversioned, so `weekly_commit` pins the last commit before each ISO week: at most one rebuild a week. `mdx.py` turns Starlight MDX into Markdown (partials inlined, API requests as code blocks, links absolute). Sources now fetch only the included subtrees.
- `royal-road/deploy/lightspeed/docs/`: OLS answers from two FAISS indexes (`ols_config.reference_content`): our docs (git-tracked Markdown of royal-road/infrastructure, `FORK.md`, `royal-road/**/README.md`, `CHANGELOG.md`, `WP6-TRIAGE.md`) and upstream docs (Kubernetes, Tekton Pipelines/Triggers, Pipelines-as-Code, Rook, cert-manager, VictoriaMetrics/operator/Logs/Traces, Velero, Istio) **at the versions the cluster runs**. Every chunk carries its title and a link (versioned upstream page, or the GitHub file), which OLS returns as `referenced_documents`; the system prompt makes the model prefer our docs for questions about this cluster and cite them.
- Tekton Pipeline `lightspeed-docs-index`: a discover Task reads the Kubernetes version and the image tags of named workloads (`sources.yaml`, installed as a ConfigMap; read-only ClusterRole with `resourceNames`, generated from it), renders the docs refs, and fingerprints versions + our Markdown + tooling. If `<image>:fp-<hash>` exists it skips the build; otherwise it fetches the docs, runs gitleaks and a secret gate on every chunk (a finding in our docs fails the build), embeds with the OLS image itself (same llama-index, FAISS and all-mpnet-base-v2 as at query time), and pushes a `FROM scratch` image with buildah from `tekton-catalog`. A rollout Task then patches OLS's image volume to the new digest and restores the previous one if OLS doesn't turn Ready. Concurrent runs are ordered by discovery time. Triggers: a daily CronJob, and Pipelines-as-Code on pushes to royal-road/infrastructure that change Markdown (`tekton/pac/`). Nothing needs a release when the cluster is upgraded.
- `42-ols.yaml` mounts the index as an image volume (GA in Kubernetes 1.36) at `/rag`; OLS memory request/limit raised to 1.5/3 GiB (1.1 GB resident with the full index). `40-ols-config.yaml`: `reference_content` and the documentation rules in the system prompt.
- Embeddings on a GPU by default: an OpenAI-compatible `/v1/embeddings` serving the same all-mpnet-base-v2 weights (GPUStack + Infinity, fp32 without TF32), used only after a parity gate against the local model (cosine >= 0.999 and identical top-5 for 20 questions on a 200-chunk sample); CPU fallback within a time budget; `embedder: cpu` keeps the CPU path. Text-embeddings-inference was rejected by the gate (tanh GeLU).
- Full index for production versions: 15,835 chunks, 102 MB. Unit tests and `.github/workflows/royal-road-lightspeed-docs.yml` (in the pinned OLS image).
- Verified on kind (Kubernetes 1.36.1, Tekton v1.15.5, the real GPUStack model): bootstrap from the placeholder, a skipped run when nothing changed, a Rook operator image bump picked up by the next scheduled run and rolled out with no manual step, rollback on a broken index, ordering of concurrent rollouts, and answers citing the versioned docs.

## Perses dashboards without the Cluster Observability Operator

- Observe › Dashboards (Perses) (`/monitoring/v2/dashboards`): `royal-road/deploy/monitoring-console-plugin.yaml` runs the `monitoring-console-plugin` image COO 1.5.2 ships for consoles ≥ 4.22 (v1.0.0, digest-pinned, `-features=perses-dashboards`) next to our `monitoring-plugin`. No build change: the image already has the plugin name, i18n namespace and proxy path the Perses pages hard-code. COO 1.4's plugin (v0.5.3, react-router 5) fails on this console.
- `royal-road/deploy/perses/` (kustomize, namespace `perses`): COO 1.5.2's Perses CRDs, perses-operator v0.4.0 and a `Perses` v0.54.0 instance configured as COO's UIPlugin reconciler does (Kubernetes TokenReview authentication and SubjectAccessReview authorization, file database), with cert-manager instead of OpenShift's service CA; aggregated roles (`view` reads, `edit` edits dashboards, `admin` edits datasources, global datasources cluster-admin only); a global datasource on thanos-querier 9091 and a per-namespace datasource on the 9092 tenancy port. Perses forwards the user's own token, so tenancy stays with kube-rbac-proxy and prom-label-proxy. `plugin-proxy.sh` adds the Perses route to an existing `BRIDGE_PLUGIN_PROXY`.
- Security findings encoded in the manifests: an egress NetworkPolicy, because a dashboard editor could otherwise send viewers' tokens to any URL (reproduced on kind); `create pods.metrics.k8s.io` for namespace roles, because Perses queries with POST and kube-rbac-proxy maps that to `create`. The tenancy prom-label-proxy needs `--enable-label-apis` for dashboard variables.
- Running COO itself was tried on kind and rejected: it needs `config.openshift.io` APIServer and ClusterVersion, the Console operator CR, service-CA certificates and OLM (README "Perses dashboards").
- Verified on kind with the console image in-cluster as a cluster-admin and as a namespace user, 29 migrated dashboards and a kube-rbac-proxy/prom-label-proxy thanos-querier stand-in.

## Tekton Results for the pipelines plugin

- Core patch: the bridge's `/api/dev-console/tekton-results/*` proxy took its CA from `/var/serving-cert/tls.crt` (OpenShift's service CA) and, off-cluster, its host from a `route.openshift.io` Route. New flags `--tekton-results-ca-file` / `BRIDGE_TEKTON_RESULTS_CA_FILE` (same default) and `--tekton-results-api-host` / `BRIDGE_TEKTON_RESULTS_API_HOST` (empty: unchanged lookup). Unit test for both. Candidate for upstream.
- `royal-road/deploy/README.md` ("Tekton Results"): how the plugin detects Results (per user, needs read on `tektonresults.operator.tekton.dev`, which the operator's Helm chart does not grant), the proxy address and CA, the Results API's SubjectAccessReview and the aggregated roles, and the user-settings namespace the PipelineRuns list depends on. The plugin README points there.
- Verified on kind: Tekton operator Helm chart 0.81.3 with Results v0.20.0 (CloudNativePG database, cert-manager certificate, file logs), console in-cluster with the CA flag and the pipelines plugin: pruned runs listed and their logs shown, Overview without "Data is incomplete", a `view`-only user allowed in its namespace and refused elsewhere, and `x509: certificate signed by unknown authority` without the right CA.

## Fix: Control Plane status on kubeadm

- The Overview's Control Plane item queried OpenShift-only namespaces, so API Servers, Controller Managers and Schedulers showed "Unknown". The queries now match on the job (and kubeadm's `kube-system/kube-apiserver-<node>` pods for the API server count).

## Logs from VictoriaLogs: logging-view-plugin and vl-tenancy-proxy

- `royal-road/plugins/logging-view-plugin/` builds openshift/logging-view-plugin from `release-coo-ocp-4.22` (pinned commit) with four patches that make it read VictoriaLogs: a `vlogs` label schema (`namespace`, `pod`, `container`, `level`) as default, LogsQL instead of LogQL, VictoriaLogs' `/select/logsql` endpoints (query, hits histogram, stats graphs, field values, live tail), and no audit tenant or Loki ruler alert sources. Observe › Logs (admin and developer) and the Pod "Aggregated Logs" tab work.
- `vl-tenancy-proxy` (Go, in the same image) takes the user's token from the bridge's plugin proxy, checks it with a TokenReview and `get pods/log` SubjectAccessReviews, and adds the allowed namespaces and the tenant (application / infrastructure) to every query as VictoriaLogs `extra_stream_filters`. Client-sent extra filters and tenant headers are dropped; endpoints that ignore extra filters are not reachable.
- `royal-road/deploy/logging-view-plugin.yaml` (Deployment with both containers, RBAC, NetworkPolicies) and the "Logging plugin" section of `royal-road/deploy/README.md` with the `BRIDGE_PLUGINS` and `BRIDGE_PLUGIN_PROXY` values. `.github/workflows/royal-road-logging-view-plugin.yml` pushes `ghcr.io/royal-road/logging-view-plugin`.
- Verified on kind with VictoriaLogs v1.53.0 and Alloy-labelled logs in three namespaces; a namespace-limited ServiceAccount sees only its namespace.

## Lightspeed AI assistant

- `royal-road/deploy/lightspeed/`: OpenShift Lightspeed without the operator, in namespace `openshift-lightspeed`. OLS (public image pinned by digest) talks to a GPUStack model over chat completions (`openai` provider with `use_responses_api: false`) and calls a read-only kubernetes-mcp-server (v0.1.3) with the user's own token. HTTPS from the bridge to OLS uses a namespace-local cert-manager CA passed to the bridge in `BRIDGE_PLUGIN_PROXY` (`plugin-proxy.sh` prints the value). NetworkPolicies admit only console → OLS/plugin and OLS → MCP; an optional policy also restricts OLS egress. Cluster-admins can use it with no binding; `optional/query-access-binding.yaml` widens access. README covers apply order, the bridge env values and rollback.
- `royal-road/plugins/lightspeed-service/rr_ols_shim.py`, mounted from a ConfigMap: OLS exits without OpenShift's ClusterVersion and returns 500 to every user without a TokenReview UID (all Dex users). The shim sets a fixed cluster ID and derives a UUIDv5 from the username. Unit tests, and `.github/workflows/royal-road-lightspeed-service.yml` also checks the patches still apply to the pinned OLS image.
- `royal-road/plugins/lightspeed-console-plugin/` builds openshift/lightspeed-console `main` (the build for console 4.22+) on public images; `.github/workflows/royal-road-lightspeed-plugin.yml` pushes `ghcr.io/royal-road/lightspeed-console-plugin`. No patches.
- `royal-road/deploy/crds/ols.openshift.io_olsconfigs.yaml` (lightspeed-operator) and an inert `OLSConfig/cluster` turn on core's "Ask OpenShift Lightspeed" button in the YAML editor. CRD verdict added to FORK.md.
- Verified on kind with the console image running in-cluster with Dex OIDC and the real GPUStack model: streamed answer, tool call, 403 for non-admins, tools forbidden by the user's own RBAC, YAML editor button, NetworkPolicies.
## Pipelines plugin: Tekton pages via openshift-pipelines/console-plugin

- `royal-road/plugins/pipelines-console-plugin/` builds openshift-pipelines/console-plugin from `release-5.0` (pinned commit in `upstream.env`) with three patches, on public images: `node:22` to build, `ubi9/nginx-126` to serve plain HTTP on 8080. Upstream publishes images only for `main` and its operator branches.
- Patch 0001 makes the hard-coded `openshift-pipelines` namespace a build argument. It is split in two: `CLUSTER_RESOLVER_TASK_NAMESPACE` (shared Tasks the pipeline builder offers through the cluster resolver; ours: `tekton-catalog`) and `PIPELINE_NAMESPACE` (Pipelines-as-Code; ours: `pipelines-as-code`). Patch 0002 stops **Add Trigger** from creating a Route when `route.openshift.io` is absent. Patch 0003 backports upstream's fix for an intermittent crash of the PipelineRun Logs tab. All three are candidates for upstream.
- `.github/workflows/royal-road-pipelines-plugin.yml` pushes `ghcr.io/royal-road/pipelines-console-plugin:<short-sha>` and `:main` on `main`.
- `royal-road/deploy/pipelines-console-plugin.yaml` and the `## Pipelines plugin` section of `royal-road/deploy/README.md` cover the Deployment, the Service and the `BRIDGE_PLUGINS` value (`pipelines-console-plugin=...`). `pipelines-consoleplugin.yaml` lists it on the Dynamic Plugins page. It isn't part of the cutover: deploy it once Tekton has a control plane again.
- Verified on kind with Tekton Pipelines v1.18.0 and Triggers v0.38.0: lists, details, logs, the builder (catalog Tasks from `tekton-catalog`, saved as cluster resolver references), Triggers, Add Trigger, and topology. Without the Tekton CRDs the plugin adds nothing.

## Readable error page traces

- `CONSOLE_KEEP_NAMES=1` (set in `royal-road/Dockerfile`) keeps function and class names in the minified bundles, so React component traces name real components. JS grows from 14.29 MB to 15.30 MB raw (+7.1%) and from 4.05 MB to 4.19 MB gzip (+3.6%). Unset, the build is unchanged from upstream.
- The error details modal maps component and stack trace locations to source files with the source maps the console already serves. A switch shows the raw traces, and the copy button copies both. If a map can't be fetched, the raw trace is shown.

## Fix: alerting rules without an `alerts` list

- VictoriaMetrics' rules API omits `alerts` on inactive alerting rules (Prometheus sends `[]`). Core's `getAlertsAndRules` and monitoring-plugin's copy of it now treat the missing field as an empty list. Before, Topology crashed with "Cannot read properties of undefined (reading 'forEach')" once metrics were reachable.

## Kubernetes branding and the Dynamic Plugins page

- Branding by configuration only: `royal-road/deploy/console-branding-configmap.yaml` holds the CNCF Kubernetes logos (masthead light and dark, favicon), and `console-deployment-patch.yaml` mounts it and sets `BRIDGE_CUSTOM_LOGO_FILES`, `BRIDGE_CUSTOM_FAVICON_FILES` and `BRIDGE_CUSTOM_PRODUCT_NAME=Kubernetes`. `BRIDGE_BRANDING` stays `okd`. The two masthead SVGs get a `width`/`height` on the root element; with only a `viewBox` they render 0×0 in the masthead.
- Administration › Dynamic Plugins no longer shows "Model does not exist". `royal-road/deploy/crds/90_consoleplugins.crd.yaml` (openshift/api, same pin) and `consoleplugins.yaml` describe the plugins `BRIDGE_PLUGINS` loads. `console-extensions-reader.yaml` replaces the ClusterRole that was in `ceph-dashboard-consolelink.yaml` and adds read access to `consoleplugins`.
- Core patch: when `consoles.operator.openshift.io` is absent, the Dynamic Plugins nav item and the Overview popover's "View all" open the ConsolePlugin list, the Enabled state comes from the bridge's plugin list, and the enable/disable and bulk controls are hidden (they would patch the missing operator config). Without the ConsolePlugin CRD the nav item is hidden.

## WP8: Deployment hand-off

- `royal-road/deploy/README.md` starts with the cutover order: plugins, CRDs and the resources that use them, then the console Deployment switch, verification, and rollback. The 2021 console keeps running until parity is confirmed.
- `royal-road/deploy/console-deployment-patch.yaml` switches an existing stock console Deployment to this image, adds `BRIDGE_PLUGINS` for both plugins and a `/health` readiness probe, and leaves every other setting alone.
- `royal-road/dev/run-bridge.sh` gives the bridge its own ServiceAccount token file and trusts the kind API server's CA, so dashboards and user settings work off-cluster.

## WP4: Observe pages via monitoring-plugin (part B)

- `royal-road/plugins/monitoring-plugin/` builds openshift/monitoring-plugin from `release-5.0` (pinned commit in `upstream.env`) on public images: `node:22` and `golang:1.26` to build, `ubi9/ubi-minimal` to run. No published image matches 5.0: quay.io only has development tags, and upstream's Dockerfiles need Red Hat registry credentials. No patches are needed.
- The plugin's Go backend serves the static bundle and patches the manifest for the enabled features (`alerting,metrics,legacy-dashboards,targets`). It hard-codes no Thanos or Alertmanager host. The frontend uses the bridge's `/api/prometheus{,-tenancy}` and `/api/alertmanager{,-tenancy}` proxies, so no `BRIDGE_PLUGIN_PROXY` is needed.
- `.github/workflows/royal-road-monitoring-plugin.yml` pushes `ghcr.io/royal-road/monitoring-plugin:<short-sha>` and `:main` on `main`.
- `royal-road/deploy/monitoring-plugin.yaml` adds the Deployment and Service (plain HTTP on 9443), the `openshift-config-managed` namespace, and a Role that lets the bridge read dashboard ConfigMaps there. `monitoring-dashboard-example.yaml` is a sample dashboard. The `## Monitoring plugin` section of `royal-road/deploy/README.md` covers the `BRIDGE_PLUGINS` value, the endpoints each page calls, tenancy, the `prometheus="openshift-monitoring/k8s"` label the Alerting pages' default "Platform" filter needs, and the checks left for production.
- Verified on kind: alerts, silences (create through the bridge, list), alerting rules, metrics query, dashboards and targets. A namespace-scoped user's requests go to the tenancy paths with `namespace=<ns>`.

## WP5: Faster Helm release listing

- `/api/helm/releases` no longer decodes superseded release Secrets. It lists Secrets with `status!=superseded` and decodes only the highest revision of each release, then applies Helm's `action.List` as before. The JSON is unchanged.
- On kind with 600 release Secrets (90% superseded), the all-namespaces list went from about 263 ms to 34 ms (`limitInfo=true`) and from 268 ms to 42 ms (full releases).
- Topology still fetches full releases.

## WP6: Triage the old fork's fixes

- `royal-road/WP6-TRIAGE.md` gives a verdict and evidence for every Royal Road commit on `legacy/kubernetes-console-2022`.
- `royal-road/deploy/user-settings.yaml`: the `openshift-console-user-settings` namespace and the console-operator's Role, bound to the console ServiceAccount. Without them, every page load makes about 30 failing `POST /api/console/user-settings` calls, and preferences stay in the browser.
- `royal-road/deploy/monitoring/console-recording-rules.yaml`: eight recording rules that core's pod, namespace, cluster and node graphs query, which only OpenShift's monitoring stack defines. Packaged as a VMRule, with a promtool unit test. The pod network rules drop OpenShift's `pod_network_name_info` join.
- Core patch: `CAN_CREATE_PROJECT` is set to `false` when the project API returns 404. Before, the flag stayed pending on Kubernetes, which left the User Preferences "Project" field and every namespace dropdown (`NsDropdown`) loading forever.

## WP3: Networking via networking-console-plugin

- `royal-road/plugins/networking-console-plugin/` builds openshift/networking-console-plugin from `release-5.0` (pinned commit in `upstream.env`) with our patches. It uses public images: `node:22` to build, `ubi9/nginx-126` to serve plain HTTP on 8080. No published image matches 5.0; OKD's payload build is a pre-release from August 2026 with no stable tag.
- `.github/workflows/royal-road-networking-plugin.yml` pushes `ghcr.io/royal-road/networking-console-plugin:<short-sha>` and `:main` on `main`.
- Patch 0001 hides Routes unless `route.openshift.io` exists (`console.flag/model`). Patch 0002 fixes the 404 on **Create Ingress** and **Edit Ingress** (plural URL with no static Ingress model in core). Both are candidates for upstream.
- `royal-road/deploy/networking-console-plugin.yaml` and the `## Networking plugin` section of `royal-road/deploy/README.md` cover the Deployment, the Service, and the `BRIDGE_PLUGINS` value. It runs over plain HTTP in-cluster because there is no service CA.

## WP7: Ceph dashboard link

- `royal-road/deploy/crds/00_consolelinks.crd.yaml` from openshift/api at the console's `go.mod` pin.
- `royal-road/deploy/ceph-dashboard-consolelink.yaml`: an `ApplicationMenu` ConsoleLink ("Storage" › "Ceph dashboard", placeholder URL), plus read-only RBAC so non-admin users see it.
- No storage-sidebar plugin: the application menu link is enough (decision recorded in `royal-road/deploy/README.md`).

## WP5 (item 2): ProjectHelmChartRepository CRD

- `royal-road/deploy/crds/00_projecthelmchartrepositories.crd.yaml` from openshift/api at the console's `go.mod` pin. Without it the Helm pages still worked, but every Helm page polled a 404, and the bridge logged an error on each chart index request.
- Core patch (helm-plugin): the Helm detection provider listed ProjectHelmChartRepositories at `.../namespaces/#ALL_NS#/...` when "All namespaces" was selected. The `#` truncates the URL, so the request 404'd every 10 seconds whether or not the CRD exists. It now lists across all namespaces.

## WP2: Known gating fixes

- Home > Overview (`/dashboards`) no longer requires the `OPENSHIFT` flag. It still requires `CAN_GET_NS`, `PROMETHEUS` (the `monitoring.coreos.com` `Prometheus` CRD exists) and `MONITORING` (the bridge has Thanos proxies configured).
- The cluster dashboard's Details card fetches the Kubernetes version from `/api/kubernetes/version`. The relative `version` URL resolved to `/version`, which the bridge answers with the console's HTML page, so the card always showed "Not available".

## WP4: Observe menu and configurable monitoring endpoints

- Part A (core patch): the in-cluster Thanos and Alertmanager proxy hosts are configurable through `--thanos-host`, `--thanos-tenancy-host`, `--thanos-tenancy-for-rules-host` and `--alertmanager-host` (`BRIDGE_THANOS_HOST` and so on). The defaults are the old hard-coded hosts. A unit test in `cmd/bridge/monitoring_test.go` checks the defaults and the overrides. The env vars are documented in `royal-road/deploy/README.md`.

## WP0: CI and image publishing

- `.github/workflows/royal-road-image.yml` builds `royal-road/Dockerfile` on pull requests and pushes to `main`. On `main` it pushes `ghcr.io/royal-road/console:<short-sha>` and `:main`.
- The bridge version string is the short commit SHA. The repository's tags date from Tectonic, so `git describe` would report a misleading `v6.0.6-…`.

## WP1: Buildable Dockerfile with public base images

- `royal-road/Dockerfile` keeps upstream's three stages on public images: `golang:1.26`, `node:22` (corepack enabled; Yarn comes from the repository's `yarnPath`), and `ubi9/ubi-minimal`.
- `royal-road/Dockerfile.dockerignore` excludes `.git`, `node_modules` and local build output. BuildKit picks it up instead of the root `.dockerignore` when building with `-f royal-road/Dockerfile`.
