# Nacho

Nacho ("Not another chat, obviously") is a multi-tenant chat platform: Spaces with channels, direct messages,
threads, files, search and notifications, and a sign-in of its own with passwords, one-time codes, passkeys and
identity providers over OpenID Connect. This chart runs all of it on Kubernetes, the same way for a self-hosted
installation, the hosted service and local development.

Source and issues: <https://github.com/u-nik/nacho-chat>. How to install Nacho step by step, back it up and update it:
the [installation guide](https://u-nik.github.io/nacho-chat/en/installation/overview/).

## What the chart runs

- `api`, `realtime` and `worker`: the three roles of the server, from one image. `api` also serves the web client and
  signs people in.
- PostgreSQL through CloudNativePG, NATS, object storage (RustFS) and the virus scan (ClamAV).
- Optionally OpenSearch for the message search (`opensearch.enabled`): it also finds parts of words, and stays fast with
  many millions of messages. Without it, PostgreSQL searches for whole words and the beginning of the last one.
- Optionally the media server of audio and video calls with screen sharing (LiveKit, `calls.enabled`), with TURN over
  TLS on port 443 for browsers behind a firewall that lets only HTTPS through.
- Backup of database and files with a weekly rehearsed restore, NetworkPolicies, and optionally PodMonitors, alert
  rules and a Grafana dashboard.

Each data store can be switched off and replaced by a service outside the chart: an external PostgreSQL, an S3
service, a NATS, a `clamd` or an OpenSearch. An identity provider the organization runs, such as its Keycloak, signs people in next
to the password or in its place (`signIn`). Calls can use a LiveKit that already runs (`calls.external`) instead of the
chart's.

## Minimal defaults and the production profile

The defaults are a minimal setup for a single node, whose pods request about 1 CPU and 2.5 GiB of memory (the
cluster's own pods, the ingress controller and CloudNativePG come on top): one pod per component, one PostgreSQL
instance, one NATS node, no backup, no virus scan, no NetworkPolicies and no limit per IP address before sign-in. Of
the Secrets, they need only the SMTP login; the chart generates the others. The notes after installing name what is
off.

`values-production.yaml`, which comes with the chart, switches on what production needs: two pods per role, two
PostgreSQL instances, three NATS nodes, ClamAV, the backup, the limit before sign-in through Traefik and the
NetworkPolicies. It needs at least four nodes and assumes Traefik; the environment's own values go on top, among
them the file storage as a distributed setup (`objectStore.replicas`), which is decided at the first installation.
Neither switches on calls: their media server needs two host names of its own and a load balancer that passes UDP.
Neither switches on OpenSearch either, which takes 2 GiB of memory more.

## Prerequisites

A Kubernetes minor version that is still maintained upstream; the chart refuses versions older than the oldest one CI
tests (`kubeVersion` in `Chart.yaml`). The chart creates only the application and its data stores. The minimal defaults
need an Ingress controller with a default IngressClass and CloudNativePG. Depending on what the values switch on, the
cluster also provides a Gateway instead, the Barman Cloud plugin of CloudNativePG and cert-manager for the backup,
Traefik for the limit before sign-in and for TURN of calls, a load balancer that passes UDP for the media of calls, a
network plugin that enforces NetworkPolicies, and the Prometheus operator. SMTP
is always external. Before it installs anything, the
chart checks that the cluster offers the APIs it needs and names what is missing.

The Secrets with credentials and keys are referenced by name (`secrets`). Those that need nothing but random values,
such as the session keys and the passwords of the bundled PostgreSQL and storage, a job of the chart creates
before every installation and upgrade if they are missing (`secrets.generate`); it never changes one that exists. The
others exist before the installation: SMTP, the identity providers, the copy outside the cluster, and the credentials of
every external service. All of them can come from External Secrets instead (`externalSecrets`). The values exist only in
the cluster: keep a copy of the generated Secrets outside it. Every field:
[Secrets](https://u-nik.github.io/nacho-chat/en/installation/production/#secrets).

## Installing

Every release publishes the chart and the images signed with cosign:
[how to verify them](https://u-nik.github.io/nacho-chat/en/installation/maintenance/#check-the-signature).

```sh
# The minimal setup
helm install nacho oci://ghcr.io/u-nik/nacho-chat/nacho --version <version> \
  --namespace nacho --values values.yaml

# Production: the profile from the unpacked chart, the environment's values on top
helm pull oci://ghcr.io/u-nik/nacho-chat/nacho --version <version> --untar
helm install nacho oci://ghcr.io/u-nik/nacho-chat/nacho --version <version> \
  --namespace nacho --values nacho/values-production.yaml --values values.yaml

helm test nacho --namespace nacho
```

With ArgoCD, the Application names `values-production.yaml` under `valueFiles`, before the environment's values.

`helm test` asks `api` whether it is ready, which it is once it reaches its database. ArgoCD skips the test pod.

## Values

Every value is described in `values.yaml` (`helm show values oci://ghcr.io/u-nik/nacho-chat/nacho`), and
`values.schema.json` rejects unknown keys and contradicting settings. An example of the values of a production
environment over the profile is in
[docs/values.example.yaml](https://github.com/u-nik/nacho-chat/blob/main/docs/values.example.yaml).

| Area | Values |
|---|---|
| Addresses | `hosts`, `publicPort` |
| Routing | `ingress` (annotations for every Ingress, per host name and before sign-in) or `gateway`; `signInRateLimit` for Traefik; `fileHost.nosniff`, a header on the file host; `api.trustedProxies`, the number of proxies in front of `api` |
| Settings of the installation | `registration`, `spaces`, `appName`, `smtp`, `push`, `linkPreviews`, `outboundIntegrations`, `outbound`, `mcp`, `clientErrorReports` |
| Calls | `calls`: the chart's media server (`calls.enabled`) or an existing one (`calls.external`) |
| Roles | `api`, `realtime`, `worker`, `autoscaling` |
| Data stores | `postgres`, `objectStore`, `nats` / `externalNats`, `clamav`, `opensearch` / `externalOpensearch`, each with its way outside the chart |
| Sign-in | `signIn`: the password, Google, Microsoft and further identity providers over OpenID Connect; `platformAdmins` |
| Backup | `backup`, including an encrypted copy outside the cluster |
| Secrets | `secrets`, `externalSecrets` |
| Observability | `observability` |
| Network | `networkPolicies` |

### Existing clusters

- For every pod: `nodeSelector`, `tolerations`, `priorityClassName`, `podAnnotations`, `podLabels`,
  `imagePullSecrets`, `serviceAccount`; `commonLabels` on every resource.
- Per component (`api`, `realtime`, `worker`, `clamav`, `objectStore`, `backup.store`, `postgres`, `calls`,
  `opensearch`): the same pod settings plus `affinity` and `topologySpreadConstraints`, on top of those for every pod.
- `api`, `realtime` and `worker` also take `extraEnv`, `extraEnvFrom`, `extraVolumes`, `extraVolumeMounts`,
  `extraContainers` and `extraInitContainers`; `api` and `realtime` `serviceAnnotations`.
- `extraObjects`: further manifests, for example cert-manager certificates, rendered with the chart's names.
- `imageRegistry` for a mirror, which has to hold the images under the digests in `files/image-values.yaml`; a
  `repository`, `tag` and `digest` per image; `extraCA` for additional certificate authorities.

## Upgrades

Chart and application share one version. Read the release notes of every release between the installed one and the
target: they name what an upgrade needs, and what skipping releases risks.

## Uninstalling

`helm uninstall` leaves the data: the database (the `Cluster` of CloudNativePG, `postgres.keepOnUninstall`), the volumes
of the file storage and of the backup storage, and the generated Secrets. A new installation with the same release name
in the same namespace goes on with them. The volume of OpenSearch goes: `worker` makes its index again from the
database. How to come back under another release name, and how to delete everything: [Uninstall](https://u-nik.github.io/nacho-chat/en/installation/maintenance/#uninstall).

## License

Apache License 2.0.
