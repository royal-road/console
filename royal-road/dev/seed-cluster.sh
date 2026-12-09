#!/usr/bin/env bash
# Seed a cluster so it stands in for the production cluster described in
# FORK.md ("Verification environment"):
#   - the only OpenShift CRD production has: helmchartrepositories.helm.openshift.io
#   - Rook CRDs (no operator), so storage-related flags behave as in production
#   - the prometheus-operator Prometheus CRD, which production also has
#   - a few Helm releases with several upgrades each, so superseded revisions exist
#   - a few small workloads for the native app's lists, in demo-workloads:
#     a Deployment, a StatefulSet, a Job, a CronJob, and a Deployment that
#     crash-loops, so there are pods, logs, restarts and a previous log to look at
#   - a cluster-admin ServiceAccount for running the bridge off-cluster
#
# Usage: royal-road/dev/seed-cluster.sh <kubeconfig>
# kind-up.sh and container-cluster-up.sh run it. It uses only the given
# kubeconfig, never $KUBECONFIG or ~/.kube/config. Re-running it finishes a
# partial seed and leaves a complete one unchanged.
#
# Extra CRDs from royal-road/deploy/crds/ are NOT installed here; work packages
# that add them apply them explicitly so "with and without" can be compared.
set -euo pipefail

if [ $# -lt 1 ] || [ ! -f "$1" ]; then
  echo "usage: $0 <kubeconfig>" >&2
  exit 2
fi
export KUBECONFIG=$1

# openshift/api commit the console vendors (go.mod replace directive).
OPENSHIFT_API_SHA=6ab113cb736829b0cb17174b9b26d355e4cda3a0
ROOK_VERSION=v1.21.2
PROMETHEUS_OPERATOR_VERSION=v0.86.2
BUSYBOX_IMAGE=busybox:1.38.0
HELM_RELEASES=${HELM_RELEASES:-6}   # releases per namespace
HELM_UPGRADES=${HELM_UPGRADES:-5}   # upgrades per release

kubectl cluster-info >/dev/null

kubectl apply --server-side -f \
  "https://raw.githubusercontent.com/openshift/api/${OPENSHIFT_API_SHA}/helm/v1beta1/zz_generated.crd-manifests/00_helmchartrepositories.crd.yaml"
kubectl apply --server-side -f \
  "https://raw.githubusercontent.com/rook/rook/${ROOK_VERSION}/deploy/examples/crds.yaml"
# Production runs prometheus-operator; the console's PROMETHEUS flag (which
# gates the Overview dashboard) checks for this CRD.
kubectl apply --server-side -f \
  "https://raw.githubusercontent.com/prometheus-operator/prometheus-operator/${PROMETHEUS_OPERATOR_VERSION}/example/prometheus-operator-crd/monitoring.coreos.com_prometheuses.yaml"

# Cluster-admin identity for the bridge (BRIDGE_USER_AUTH=disabled).
kubectl -n kube-system get sa console-dev >/dev/null 2>&1 ||
  kubectl -n kube-system create sa console-dev
kubectl get clusterrolebinding console-dev >/dev/null 2>&1 ||
  kubectl create clusterrolebinding console-dev --clusterrole=cluster-admin \
    --serviceaccount=kube-system:console-dev

# Helm releases with superseded revisions, from a chart generated locally (no
# network chart repo needed). Each release ends at revision 1 + HELM_UPGRADES.
# A release that is missing or behind gets only the revisions it lacks.
chartdir=$(mktemp -d)
trap 'rm -rf "$chartdir"' EXIT
helm create "$chartdir/demo" >/dev/null
for ns in helm-a helm-b helm-c; do
  for i in $(seq 0 $((HELM_RELEASES - 1))); do
    # "<revision> <status>" of the latest revision; empty for a missing release.
    latest=$(helm history "demo-$i" -n "$ns" --max 1 -o yaml 2>/dev/null |
      awk '$1 == "revision:" { r = $2 } $1 == "status:" { s = $2 } END { if (r) print r, s }') || true
    read -r revision status <<<"${latest:-0 missing}"
    # A run killed mid-command leaves the release pending, and every later
    # upgrade fails with "another operation is in progress". Clear it first.
    case $status in
      pending-install)
        helm uninstall "demo-$i" -n "$ns" >/dev/null
        revision=0
        ;;
      pending-*)
        helm rollback "demo-$i" -n "$ns" >/dev/null
        revision=$((revision + 1))
        ;;
    esac
    for ((r = revision; r <= HELM_UPGRADES; r++)); do
      # replicaCount=0: no pods, so the cluster stays light.
      helm upgrade --install "demo-$i" "$chartdir/demo" -n "$ns" --create-namespace \
        --set replicaCount=0 --set podAnnotations.rev="r$r" >/dev/null
    done
  done
done

echo "Helm release secrets: $(kubectl get secrets -A -l owner=helm --no-headers | wc -l)"

sed "s|BUSYBOX_IMAGE|${BUSYBOX_IMAGE}|" <<'EOF' | kubectl apply -f -
apiVersion: v1
kind: Namespace
metadata:
  name: demo-workloads
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: demo-workloads
  labels:
    app: web
spec:
  replicas: 2
  selector:
    matchLabels:
      app: web
  template:
    metadata:
      labels:
        app: web
    spec:
      terminationGracePeriodSeconds: 1
      initContainers:
        - name: setup
          image: BUSYBOX_IMAGE
          command: ["sh", "-c", "echo preparing; sleep 1; echo ready"]
      containers:
        - name: app
          image: BUSYBOX_IMAGE
          command: ["sh", "-c", "i=0; while true; do i=$((i + 1)); echo \"request $i served\"; sleep 5; done"]
          resources:
            requests:
              cpu: 5m
              memory: 8Mi
            limits:
              memory: 32Mi
        - name: sidecar
          image: BUSYBOX_IMAGE
          command: ["sh", "-c", "while true; do echo \"metrics flushed\"; sleep 30; done"]
          resources:
            requests:
              cpu: 5m
              memory: 8Mi
            limits:
              memory: 32Mi
---
apiVersion: v1
kind: Service
metadata:
  name: store
  namespace: demo-workloads
spec:
  clusterIP: None
  selector:
    app: store
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: store
  namespace: demo-workloads
  labels:
    app: store
spec:
  serviceName: store
  replicas: 1
  selector:
    matchLabels:
      app: store
  template:
    metadata:
      labels:
        app: store
    spec:
      terminationGracePeriodSeconds: 1
      containers:
        - name: store
          image: BUSYBOX_IMAGE
          command: ["sh", "-c", "while true; do echo \"checkpoint written\"; sleep 20; done"]
          resources:
            requests:
              cpu: 5m
              memory: 8Mi
            limits:
              memory: 32Mi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: crasher
  namespace: demo-workloads
  labels:
    app: crasher
spec:
  replicas: 1
  selector:
    matchLabels:
      app: crasher
  template:
    metadata:
      labels:
        app: crasher
    spec:
      terminationGracePeriodSeconds: 1
      containers:
        - name: crasher
          image: BUSYBOX_IMAGE
          command: ["sh", "-c", "echo starting; sleep 2; echo \"cannot reach the database\" >&2; exit 1"]
          resources:
            requests:
              cpu: 5m
              memory: 8Mi
            limits:
              memory: 32Mi
---
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate
  namespace: demo-workloads
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: migrate
          image: BUSYBOX_IMAGE
          command: ["sh", "-c", "echo migrating; sleep 3; echo done"]
---
apiVersion: batch/v1
kind: CronJob
metadata:
  name: report
  namespace: demo-workloads
spec:
  schedule: "*/5 * * * *"
  concurrencyPolicy: Forbid
  successfulJobsHistoryLimit: 2
  failedJobsHistoryLimit: 1
  jobTemplate:
    spec:
      backoffLimit: 0
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: report
              image: BUSYBOX_IMAGE
              command: ["sh", "-c", "echo \"report written\""]
EOF
