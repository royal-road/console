//! Which labels a reader needs, and where in the console the alert leads.

use crate::payload::{Alert, Labels};
use crate::time::Millis;

/// Shown elsewhere (title, colour) or meaningless to a reader.
const DROPPED: &[&str] = &[
    "__name__",
    "alertname",
    "severity",
    "alertgroup",
    "alertstate",
    "prometheus",
    "exported_prometheus",
    "prometheus_replica",
    "receive",
    "tenant_id",
];

/// Scrape plumbing: kept, but on one small line.
const FOLDED: &[&str] = &[
    "job",
    "instance",
    "endpoint",
    "metrics_path",
    "scheme",
    "uid",
    "id",
    "image",
    "exported_job",
    "exported_instance",
    "exported_namespace",
    "exported_pod",
    "exported_service",
    "scrape_job",
    "service_instance_id",
    "pod_template_hash",
    "controller_revision_hash",
];

/// Identifying labels, most specific place first. Others follow alphabetically.
const ORDER: &[&str] = &[
    "namespace",
    "deployment",
    "k8s_deployment_name",
    "statefulset",
    "k8s_statefulset_name",
    "daemonset",
    "k8s_daemonset_name",
    "cronjob",
    "job_name",
    "pod",
    "container",
    "service",
    "ingress",
    "persistentvolumeclaim",
    "node",
    "host",
];

pub fn is_dropped(key: &str) -> bool {
    DROPPED.contains(&key) || key.starts_with("__")
}

pub fn is_folded(key: &str) -> bool {
    FOLDED.contains(&key)
}

/// Reading order: folded labels last, the known places first, then names
/// before other labels (`model_name` before `model_id`).
pub fn rank(key: &str) -> (bool, usize, bool, &str) {
    (is_folded(key), ORDER.iter().position(|o| *o == key).unwrap_or(ORDER.len()), !key.ends_with("name"), key)
}

pub type Pairs<'a> = Vec<(&'a str, &'a str)>;

/// The labels kube-state-metrics' own scrape adds to series that name no pod
/// (`kube_deployment_*`, `kube_cronjob_*`): they describe the exporter, not
/// the alert's subject. When a series is about a pod, its `container` is that
/// pod's container, so this does not match.
const KSM_SCRAPE: &[&str] = &["pod", "container", "service"];

fn is_ksm_scrape(labels: &Labels) -> bool {
    let is = |k: &str| labels.get(k).map(String::as_str) == Some("kube-state-metrics");
    is("job") && is("container")
}

/// Identifying labels in reading order, then folded ones; dropped labels go.
pub fn classify(labels: &Labels) -> (Pairs<'_>, Pairs<'_>) {
    let ksm = is_ksm_scrape(labels);
    let folded_here = |k: &str| is_folded(k) || ksm && KSM_SCRAPE.contains(&k);
    let mut identifying: Vec<(&str, &str)> = labels
        .iter()
        .filter(|(k, _)| !is_dropped(k) && !folded_here(k))
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    identifying.sort_by_key(|(k, _)| rank(k));
    let folded =
        labels.iter().filter(|(k, _)| folded_here(k)).map(|(k, v)| (k.as_str(), v.as_str())).collect();
    (identifying, folded)
}

/// `Namespace`, `Deployment`, `PVC`, `Model name`.
pub fn title(key: &str) -> String {
    match key {
        "k8s_deployment_name" => return "Deployment".into(),
        "k8s_statefulset_name" => return "StatefulSet".into(),
        "k8s_daemonset_name" => return "DaemonSet".into(),
        "statefulset" => return "StatefulSet".into(),
        "daemonset" => return "DaemonSet".into(),
        "cronjob" => return "CronJob".into(),
        "job_name" => return "Job".into(),
        "persistentvolumeclaim" => return "PVC".into(),
        _ => {}
    }
    let spaced = key.replace('_', " ");
    let mut c = spaced.chars();
    c.next().map_or_else(String::new, |f| f.to_uppercase().chain(c).collect())
}

/// A workload the console's Observe tab can show.
#[derive(Debug, PartialEq, Eq)]
pub struct Workload<'a> {
    /// The console's path segment: `deployments`, `statefulsets`, ...
    pub plural: &'static str,
    pub namespace: &'a str,
    pub name: &'a str,
}

pub fn workload(labels: &Labels) -> Option<Workload<'_>> {
    let namespace = labels.get("namespace").filter(|v| !v.is_empty())?;
    const KINDS: &[(&str, &str)] = &[
        ("deployment", "deployments"),
        ("k8s_deployment_name", "deployments"),
        ("statefulset", "statefulsets"),
        ("k8s_statefulset_name", "statefulsets"),
        ("daemonset", "daemonsets"),
        ("k8s_daemonset_name", "daemonsets"),
        ("pod", "pods"),
    ];
    let ksm = is_ksm_scrape(labels);
    KINDS.iter().filter(|(label, _)| !(ksm && *label == "pod")).find_map(|(label, plural)| {
        let name = labels.get(*label).filter(|v| !v.is_empty())?;
        Some(Workload { plural, namespace, name })
    })
}

/// Where an alert's subject lives in the console.
#[derive(Debug, PartialEq, Eq)]
pub enum Target<'a> {
    /// A workload with an Observe tab (`deployments`, `statefulsets`, `daemonsets`, `pods`).
    Workload(Workload<'a>),
    /// A namespaced resource without an Observe tab (`cronjobs`, `persistentvolumeclaims`).
    Resource { plural: &'static str, kind: &'static str, namespace: &'a str, name: &'a str },
    /// A cluster node, linking to its Hardware tab.
    Node(&'a str),
    /// A namespace with no more specific workload, resource, or node label.
    Namespace(&'a str),
    /// Cluster-wide alert with no workload, resource, node, or namespace.
    Cluster,
}

pub fn target(labels: &Labels) -> Target<'_> {
    if let Some(w) = workload(labels) {
        return Target::Workload(w);
    }
    let namespace = labels.get("namespace").filter(|v| !v.is_empty()).map(String::as_str);
    if let Some(namespace) = namespace {
        const RESOURCES: &[(&str, &str, &str)] =
            &[("cronjob", "cronjobs", "CronJob"), ("persistentvolumeclaim", "persistentvolumeclaims", "PVC")];
        if let Some((plural, kind, name)) = RESOURCES.iter().find_map(|(label, plural, kind)| {
            let name = labels.get(*label).filter(|v| !v.is_empty())?;
            Some((*plural, *kind, name.as_str()))
        }) {
            return Target::Resource { plural, kind, namespace, name };
        }
    }
    if let Some(node) = labels.get("node").filter(|v| !v.is_empty()) {
        return Target::Node(node.as_str());
    }
    if let Some(namespace) = namespace {
        return Target::Namespace(namespace);
    }
    Target::Cluster
}

const OBSERVE_LEAD_MS: Millis = 30 * 60_000;

/// Where "Investigate" goes: observe-plugin's deep link (from 30 minutes
/// before the alert started, closing 30 minutes after it resolved), or the
/// resource page when the alert is about a CronJob, PVC, or Node.
///
/// Precedence: workload Observe tab → CronJob/PVC resource page → Node
/// Hardware tab → namespace Observe tab → Observe › Alerts focused on the rule.
pub fn console_link(console: &str, alert: &Alert) -> String {
    let console = console.trim_end_matches('/');
    let focus = format!("focus=alert:{}", enc(alert.alertname()));
    let mut url = match target(&alert.labels) {
        Target::Workload(w) => {
            format!("{console}/k8s/ns/{}/{}/{}/observe?{focus}", enc(w.namespace), w.plural, enc(w.name))
        }
        Target::Resource { plural, namespace, name, .. } => {
            return format!("{console}/k8s/ns/{}/{plural}/{}", enc(namespace), enc(name));
        }
        Target::Node(node) => {
            return format!("{console}/k8s/cluster/nodes/{}/hardware", enc(node));
        }
        Target::Namespace(ns) => {
            format!("{console}/k8s/cluster/namespaces/{}/observe?{focus}", enc(ns))
        }
        Target::Cluster => return alerts_link(console, &[alert]),
    };
    if let Some(window) = observe_window(&[alert]) {
        if !url.ends_with('?') {
            url.push('&');
        }
        url.push_str(&window);
    }
    url.trim_end_matches('?').to_string()
}

/// `from=…&to=…` for observe-plugin: from 30 minutes before the first alert
/// started to now, or, once every alert has ended, to 30 minutes after the
/// last one did.
fn observe_window(alerts: &[&Alert]) -> Option<String> {
    let from = alerts.iter().filter_map(|a| a.starts_ms()).min()? - OBSERVE_LEAD_MS;
    let ended = alerts.iter().map(|a| a.ended_ms()).collect::<Option<Vec<_>>>();
    let to = ended
        .and_then(|e| e.into_iter().max())
        .map_or("now".to_string(), |t| (t + OBSERVE_LEAD_MS).to_string());
    Some(format!("from={from}&to={to}"))
}

/// The namespace every alert carries, if they share one.
fn shared_namespace<'a>(alerts: &[&'a Alert]) -> Option<&'a str> {
    let ns = alerts.first()?.labels.get("namespace").filter(|n| !n.is_empty())?;
    alerts.iter().all(|a| a.labels.get("namespace") == Some(ns)).then_some(ns.as_str())
}

/// Observe › Alerts focused on the rule, over its alerts' window, in the
/// namespace they share.
pub fn alerts_link(console: &str, alerts: &[&Alert]) -> String {
    let mut query = Vec::new();
    if let Some(ns) = shared_namespace(alerts) {
        query.push(format!("ns={}", enc(ns)));
    }
    if let Some(a) = alerts.first() {
        query.push(format!("focus=alert:{}", enc(a.alertname())));
    }
    query.extend(observe_window(alerts));
    let base = format!("{}/observe/alerts", console.trim_end_matches('/'));
    if query.is_empty() { base } else { format!("{base}?{}", query.join("&")) }
}

/// A new silence matching the rule's name and, when its alerts share one, the
/// namespace. monitoring-plugin's form reads every query parameter as an
/// equality matcher.
pub fn silence_link(console: &str, alerts: &[&Alert]) -> String {
    let mut query = format!("alertname={}", enc(alerts.first().map_or("", |a| a.alertname())));
    if let Some(ns) = shared_namespace(alerts) {
        query.push_str(&format!("&namespace={}", enc(ns)));
    }
    format!("{}/monitoring/silences/~new?{query}", console.trim_end_matches('/'))
}

/// Longest Metrics link put in a message; past it the alert links to Observe.
const MAX_METRICS_LINK: usize = 2000;

/// Observe › Metrics with the rule's expression over `from..to` (epoch ms),
/// the chart's window. `None` when the link would be too long for Discord.
pub fn metrics_link(console: &str, expr: &str, (from, to): (Millis, Millis)) -> Option<String> {
    let url = format!(
        "{}/monitoring/query-browser?query0={}&from={from}&to={to}",
        console.trim_end_matches('/'),
        enc(expr.trim())
    );
    (url.len() <= MAX_METRICS_LINK).then_some(url)
}

/// Percent-encodes everything but RFC 3986 unreserved characters.
pub fn enc(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// A link annotation worth a button: `runbook_url`, `runbook`, `dashboard`.
pub fn runbook(alert: &Alert) -> Option<&str> {
    ["runbook_url", "runbook", "runbook_link"]
        .iter()
        .filter_map(|k| alert.annotations.get(*k))
        .map(|v| v.trim())
        .find(|v| v.starts_with("https://") || v.starts_with("http://"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn labels(pairs: &[(&str, &str)]) -> Labels {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }

    fn alert(json: &str) -> Alert {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn metrics_link_encodes_the_expression_and_caps_length() {
        assert_eq!(
            metrics_link("https://c/", " rate(x{a=\"b\"}[5m]) > 0.5 ", (1000, 2000)).as_deref(),
            Some(
                "https://c/monitoring/query-browser?query0=rate%28x%7Ba%3D%22b%22%7D%5B5m%5D%29%20%3E%200.5&from=1000&to=2000"
            )
        );
        assert_eq!(metrics_link("https://c", &"x".repeat(MAX_METRICS_LINK), (1, 2)), None);
    }

    #[test]
    fn identifying_labels_first_noise_folded_or_dropped() {
        let l = labels(&[
            ("alertname", "TargetDown"),
            ("severity", "warning"),
            ("prometheus", "openshift-monitoring/k8s"),
            ("alertgroup", "general.rules"),
            ("job", "scrape/x"),
            ("instance", "192.0.2.1:9100"),
            ("model_id", "55"),
            ("pod", "api-1"),
            ("namespace", "royal-road"),
            ("container", "api"),
        ]);
        let (id, folded) = classify(&l);
        assert_eq!(
            id,
            [("namespace", "royal-road"), ("pod", "api-1"), ("container", "api"), ("model_id", "55")]
        );
        assert_eq!(folded, [("instance", "192.0.2.1:9100"), ("job", "scrape/x")]);
    }

    #[test]
    fn titles() {
        assert_eq!(title("namespace"), "Namespace");
        assert_eq!(title("k8s_deployment_name"), "Deployment");
        assert_eq!(title("model_name"), "Model name");
        assert_eq!(title("persistentvolumeclaim"), "PVC");
    }

    #[test]
    fn workload_from_labels() {
        let l = labels(&[("namespace", "royal-road"), ("k8s_deployment_name", "royalroad-api")]);
        assert_eq!(
            workload(&l),
            Some(Workload { plural: "deployments", namespace: "royal-road", name: "royalroad-api" })
        );
        let l = labels(&[("namespace", "sentry"), ("pod", "relay-0"), ("statefulset", "relay")]);
        assert_eq!(workload(&l).unwrap().plural, "statefulsets");
        assert_eq!(workload(&labels(&[("pod", "x")])), None);
        assert_eq!(workload(&labels(&[("namespace", "x"), ("service", "y")])), None);
    }

    #[test]
    fn observe_deep_link_for_a_firing_workload_alert() {
        let a = alert(
            r#"{"status":"firing","startsAt":"2026-11-24T14:40:00Z",
                "labels":{"alertname":"KubePodCrashLooping","namespace":"royal-road","deployment":"royalroad-api"}}"#,
        );
        assert_eq!(
            console_link("https://console.example.com/", &a),
            "https://console.example.com/k8s/ns/royal-road/deployments/royalroad-api/observe\
             ?focus=alert:KubePodCrashLooping&from=1795529400000&to=now"
        );
    }

    #[test]
    fn resolved_alerts_link_to_a_closed_window() {
        let a = alert(
            r#"{"status":"resolved","startsAt":"2026-11-24T14:40:00Z","endsAt":"2026-11-24T14:50:00Z",
                "labels":{"alertname":"X","namespace":"n","pod":"p"}}"#,
        );
        assert!(
            console_link("https://c", &a)
                .ends_with("/k8s/ns/n/pods/p/observe?focus=alert:X&from=1795529400000&to=1795533600000")
        );
    }

    #[test]
    fn without_a_workload_the_namespace_observe_tab() {
        let a = alert(
            r#"{"status":"firing","startsAt":"2026-11-24T14:40:00Z",
                "labels":{"alertname":"IngressHigh5xxRate","namespace":"royal-road","ingress":"api",
                          "service":"royalroad-api","severity":"warning","prometheus":"p"}}"#,
        );
        assert_eq!(
            console_link("https://c", &a),
            "https://c/k8s/cluster/namespaces/royal-road/observe?focus=alert:IngressHigh5xxRate\
             &from=1795529400000&to=now"
        );
    }

    #[test]
    fn without_a_namespace_observe_alerts() {
        let a = alert(
            r#"{"status":"firing","startsAt":"2026-11-24T14:40:00Z",
                "labels":{"alertname":"NodeFilesystemSpaceFillingUp","instance":"192.0.2.1:9100"}}"#,
        );
        assert_eq!(
            console_link("https://c", &a),
            "https://c/observe/alerts?focus=alert:NodeFilesystemSpaceFillingUp&from=1795529400000&to=now"
        );
        let a = alert(r#"{"status":"firing","labels":{"alertname":"X"}}"#);
        assert_eq!(console_link("https://c", &a), "https://c/observe/alerts?focus=alert:X");
    }

    #[test]
    fn node_cronjob_and_pvc_alerts_link_to_resource_pages() {
        // Node alert (with or without namespace) maps to Node Hardware.
        let node_only = alert(
            r#"{"status":"firing","startsAt":"2026-11-24T14:40:00Z",
                "labels":{"alertname":"NodeFilesystemSpaceFillingUp","node":"worker-1"}}"#,
        );
        assert_eq!(console_link("https://c", &node_only), "https://c/k8s/cluster/nodes/worker-1/hardware");
        let node_with_ns = alert(
            r#"{"status":"firing","startsAt":"2026-11-24T14:40:00Z",
                "labels":{"alertname":"NodeHighCPU","namespace":"openshift-monitoring","node":"worker-1"}}"#,
        );
        assert_eq!(console_link("https://c", &node_with_ns), "https://c/k8s/cluster/nodes/worker-1/hardware");

        // PVC alert beats both node and namespace labels.
        let pvc = alert(
            r#"{"status":"firing","startsAt":"2026-12-05T12:38:30Z",
                "labels":{"alertname":"PersistentVolumeUsageNearFull","namespace":"openshift-monitoring",
                          "persistentvolumeclaim":"vmselect-data-0","node":"new-master2"}}"#,
        );
        assert_eq!(
            console_link("https://c", &pvc),
            "https://c/k8s/ns/openshift-monitoring/persistentvolumeclaims/vmselect-data-0"
        );

        // Workload label still wins over node, cronjob, and PVC.
        let pod_on_node = alert(
            r#"{"status":"firing","startsAt":"2026-11-24T14:40:00Z",
                "labels":{"alertname":"KubePodCrashLooping","namespace":"sentry","pod":"relay-0","node":"worker-1"}}"#,
        );
        assert!(
            console_link("https://c", &pod_on_node)
                .starts_with("https://c/k8s/ns/sentry/pods/relay-0/observe?focus=alert:KubePodCrashLooping&")
        );
    }

    /// AbuseDetectorNotSucceeding as it fired in production: kube-state-metrics'
    /// scrape adds its own pod, container and service to a CronJob series.
    #[test]
    fn kube_state_metrics_scrape_labels_are_not_the_subject() {
        let a = alert(
            r#"{"status":"firing","startsAt":"2026-11-24T14:40:00Z",
                "labels":{"alertname":"AbuseDetectorNotSucceeding","namespace":"abuse-detection",
                          "cronjob":"abuse-detector","job":"kube-state-metrics","container":"kube-state-metrics",
                          "pod":"kube-state-metrics-79bc4974d-5f5qv","service":"kube-state-metrics",
                          "instance":"192.0.2.7:8443","severity":"warning"}}"#,
        );
        assert_eq!(workload(&a.labels), None);
        let (id, folded) = classify(&a.labels);
        assert_eq!(id, [("namespace", "abuse-detection"), ("cronjob", "abuse-detector")]);
        assert!(folded.contains(&("pod", "kube-state-metrics-79bc4974d-5f5qv")));
        assert_eq!(console_link("https://c", &a), "https://c/k8s/ns/abuse-detection/cronjobs/abuse-detector");
        // A deployment label still wins over the exporter's pod.
        let l = labels(&[
            ("namespace", "sentry"),
            ("deployment", "snuba-consumer"),
            ("job", "kube-state-metrics"),
            ("container", "kube-state-metrics"),
            ("pod", "kube-state-metrics-1"),
        ]);
        assert_eq!(workload(&l).unwrap().name, "snuba-consumer");
        // A series about the exporter's own pod (no scrape job) keeps its pod.
        let l = labels(&[
            ("namespace", "openshift-monitoring"),
            ("pod", "kube-state-metrics-1"),
            ("container", "kube-state-metrics"),
        ]);
        assert_eq!(workload(&l).unwrap().plural, "pods");
    }

    #[test]
    fn label_values_are_encoded() {
        let a = alert(r#"{"status":"firing","labels":{"alertname":"A&b","namespace":"x y","pod":"p/../q"}}"#);
        assert_eq!(
            console_link("https://c", &a),
            "https://c/k8s/ns/x%20y/pods/p%2F..%2Fq/observe?focus=alert:A%26b"
        );
    }

    #[test]
    fn alerts_and_silence_links_for_a_group() {
        let a = alert(
            r#"{"status":"firing","startsAt":"2026-11-24T14:40:00Z",
                "labels":{"alertname":"KubePodCrashLooping","namespace":"sentry","pod":"c-1"}}"#,
        );
        let b = alert(
            r#"{"status":"resolved","startsAt":"2026-11-24T14:30:00Z","endsAt":"2026-11-24T14:50:00Z",
                "labels":{"alertname":"KubePodCrashLooping","namespace":"sentry","pod":"c-2"}}"#,
        );
        assert_eq!(
            alerts_link("https://c/", &[&a, &b]),
            "https://c/observe/alerts?ns=sentry&focus=alert:KubePodCrashLooping&from=1795528800000&to=now"
        );
        assert_eq!(
            silence_link("https://c/", &[&a, &b]),
            "https://c/monitoring/silences/~new?alertname=KubePodCrashLooping&namespace=sentry"
        );
        // Every alert ended: the window closes 30 minutes after the last end.
        assert!(alerts_link("https://c", &[&b]).ends_with("&from=1795528800000&to=1795533600000"));
        // No shared namespace: neither link names one.
        let c =
            alert(r#"{"status":"firing","labels":{"alertname":"KubePodCrashLooping","namespace":"other"}}"#);
        assert_eq!(
            silence_link("https://c", &[&a, &c]),
            "https://c/monitoring/silences/~new?alertname=KubePodCrashLooping"
        );
        assert!(alerts_link("https://c", &[&a, &c]).starts_with("https://c/observe/alerts?focus=alert:"));
    }

    #[test]
    fn runbook_only_when_it_is_a_web_link() {
        let a = alert(
            r#"{"status":"firing","annotations":{"runbook_url":"javascript:alert(1)","runbook":"https://r/x"}}"#,
        );
        assert_eq!(runbook(&a), Some("https://r/x"));
    }
}
