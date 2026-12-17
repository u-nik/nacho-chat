# Nacho

Nacho ("Not another chat, obviously") is a multi-tenant chat platform: Spaces with channels, direct messages,
threads, files, search and notifications, sign-in through Keycloak. This chart runs all of it on Kubernetes, the same
way for a self-hosted installation, the hosted service and local development.

Source, issues and the full documentation: <https://github.com/u-nik/nacho-chat>. The operations guide
([docs/operations.md](https://github.com/u-nik/nacho-chat/blob/main/docs/operations.md)) is the reference for
everything below.

## What the chart runs

- `api`, `realtime` and `worker`: the three roles of the server, from one image. `api` also serves the web client.
- Keycloak with the realm of the installation, applied by keycloak-config-cli.
- PostgreSQL through CloudNativePG, NATS, object storage (RustFS) and the virus scan (ClamAV).
- Backup of database and files with a weekly rehearsed restore, NetworkPolicies, and optionally PodMonitors, alert
  rules and a Grafana dashboard.

Each data store and Keycloak can be switched off and replaced by a service outside the chart: an external
PostgreSQL, an S3 service, a NATS, a `clamd` or an existing Keycloak.

## Prerequisites

A Kubernetes minor version that is still maintained upstream; the chart refuses versions older than the oldest one CI
tests (`kubeVersion` in `Chart.yaml`). The chart creates only the application and its data stores. Depending on what the
values switch on, the cluster provides an Ingress controller or a Gateway, CloudNativePG (with its Barman Cloud plugin
for the backup), cert-manager, and the Prometheus operator. SMTP is always external. Before it installs anything, the
chart checks that the cluster offers the APIs it needs and names what is missing.

The Secrets with credentials and keys exist before the installation and are referenced by name (`secrets`); the
chart generates none. They can come from External Secrets (`externalSecrets`). The operations guide lists every
field.

## Installing

Every release publishes the chart and the images signed with cosign; the operations guide shows how to verify them.

```sh
helm install nacho oci://ghcr.io/u-nik/nacho-chat/nacho --version <version> \
  --namespace nacho --values values.yaml
helm test nacho --namespace nacho
```

`helm test` asks `api` whether it is ready and Keycloak for the realm under the address the application signs in
with, through the routing. ArgoCD skips the test pod; the operations guide shows how to start it by hand there.

## Values

Every value is described in `values.yaml` (`helm show values oci://ghcr.io/u-nik/nacho-chat/nacho`), and
`values.schema.json` rejects unknown keys and contradicting settings. An example of a production environment is in
[docs/values.production.yaml](https://github.com/u-nik/nacho-chat/blob/main/docs/values.production.yaml).

| Area | Values |
|---|---|
| Addresses | `hosts`, `publicPort` |
| Routing | `ingress` (annotations for every Ingress, per host name and before sign-in) or `gateway`; `signInRateLimit` for Traefik |
| Settings of the installation | `registration`, `spaces`, `appName`, `smtp`, `push`, `linkPreviews`, `outboundIntegrations`, `outbound` |
| Roles | `api`, `realtime`, `worker`, `autoscaling` |
| Data stores | `postgres`, `objectStore`, `nats` / `externalNats`, `clamav`, each with its way outside the chart |
| Keycloak | `keycloak`, bundled or an existing one (`keycloak.enabled=false`) |
| Backup | `backup`, including an encrypted copy outside the cluster |
| Secrets | `secrets`, `externalSecrets` |
| Observability | `observability` |
| Network | `networkPolicies` |

### Existing clusters

- For every pod: `nodeSelector`, `tolerations`, `priorityClassName`, `podAnnotations`, `podLabels`,
  `imagePullSecrets`, `serviceAccount`; `commonLabels` on every resource.
- Per component (`api`, `realtime`, `worker`, `keycloak`, `clamav`, `objectStore`, `backup.store`, `postgres`): the
  same pod settings plus `affinity` and `topologySpreadConstraints`, on top of those for every pod.
- `api`, `realtime`, `worker` and `keycloak` also take `extraEnv`, `extraEnvFrom`, `extraVolumes`,
  `extraVolumeMounts`, `extraContainers` and `extraInitContainers`; `api`, `realtime` and `keycloak`
  `serviceAnnotations`.
- `extraObjects`: further manifests, for example cert-manager certificates, rendered with the chart's names.
- `imageRegistry` for a mirror, a `digest` per image, `extraCA` for additional certificate authorities.

## Upgrades

Chart and application share one version. Read the release notes of every release between the installed one and the
target; the operations guide describes what skipping releases risks.

## License

Apache License 2.0.
