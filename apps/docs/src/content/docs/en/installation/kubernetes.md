---
title: Install on Kubernetes with Helm
description: Install Nacho on a Kubernetes cluster with the Helm chart, step by step, on a small k3s cluster or on one you already have.
---

The Helm chart installs the whole of Nacho: the application, PostgreSQL, NATS and a storage for files. These steps describe the smallest setup, with one pod per component. It fits a single node; [Production on Kubernetes](./production.md) builds on it.

## Before you start

- A Kubernetes cluster, version 1.34 or newer, with a default StorageClass, and `kubectl` and `helm` on your computer.
- An ingress controller. The steps use Traefik, which [k3s](https://docs.k3s.io/quick-start) brings along; [another cluster](#another-cluster) says what differs elsewhere.
- Two host names that point to the ingress controller, here `chat.example.com` and `files.chat.example.com`.
- The address and login of an SMTP server.

## Prepare the cluster

Skip what your cluster already has.

1. Install [CloudNativePG](https://cloudnative-pg.io), which runs PostgreSQL. Nacho is tested with this version:

   ```sh
   helm install cnpg cloudnative-pg --repo https://cloudnative-pg.github.io/charts --version 0.29.2 \
     --namespace cnpg-system --create-namespace --wait
   ```

2. Install [cert-manager](https://cert-manager.io), which gets the certificates:

   ```sh
   helm install cert-manager cert-manager --repo https://charts.jetstack.io \
     --namespace cert-manager --create-namespace --set crds.enabled=true --wait
   ```

3. Tell cert-manager to use Let's Encrypt, and Traefik to wait 15 minutes for large uploads. Save this as `cluster.yaml`, enter your email address, and run `kubectl apply -f cluster.yaml`:

   ```yaml
   apiVersion: cert-manager.io/v1
   kind: ClusterIssuer
   metadata:
     name: letsencrypt
   spec:
     acme:
       server: https://acme-v02.api.letsencrypt.org/directory
       email: admin@example.com
       privateKeySecretRef:
         name: letsencrypt
       solvers:
         - http01:
             ingress:
               ingressClassName: traefik
   ---
   # Only on k3s: the settings of the Traefik it brings along.
   apiVersion: helm.cattle.io/v1
   kind: HelmChartConfig
   metadata:
     name: traefik
     namespace: kube-system
   spec:
     valuesContent: |-
       ports:
         websecure:
           transport:
             respondingTimeouts:
               readTimeout: 15m
   ```

## Install Nacho

1. Create the namespace and the Secret with the login of the SMTP server. The chart generates all other passwords and keys.

   ```sh
   kubectl create namespace nacho
   kubectl create secret generic nacho-smtp --namespace nacho \
     --from-literal=username='chat@example.com' --from-literal=password='…'
   ```

2. Save your settings as `values.yaml`:

   ```yaml
   hosts:
     app: chat.example.com
     files: files.chat.example.com

   ingress:
     annotations:
       cert-manager.io/cluster-issuer: letsencrypt
     tlsSecrets:
       app: nacho-app-tls
       files: nacho-files-tls

   fileHost:
     nosniff: true   # only with Traefik

   smtp:
     host: smtp.example.com
     port: 587
     from: chat@example.com
   ```

3. Install the chart:

   ```sh
   helm install nacho oci://ghcr.io/u-nik/nacho-chat/nacho --namespace nacho --values values.yaml
   ```

4. Wait until Nacho runs, which takes one or two minutes, and test the installation:

   ```sh
   kubectl wait deployment --all --for=condition=Available --namespace nacho --timeout=5m
   helm test nacho --namespace nacho --logs
   ```

5. Open `https://chat.example.com`, [create your account](../start/account.md) and your first [space](../start/spaces.md). Send a message and upload a file: then you know that emails, both host names and the storage work.

The generated passwords and keys exist only in the cluster. [Copy them](./backup.md#keep-the-secrets) to a safe place.

## Decide who may register

At first, everybody who can open the address can create an account. To limit that, add this to `values.yaml`:

```yaml
registration:
  mode: domains
  domains: [example.com]
```

Every change of `values.yaml` takes effect with this command. `helm list --namespace nacho` shows the installed version; without `--version`, the command also updates Nacho to the latest one.

```sh
helm upgrade nacho oci://ghcr.io/u-nik/nacho-chat/nacho --namespace nacho --values values.yaml \
  --version <installed version>
```

With the [production profile](./production.md#the-production-profile), always use the command from there instead, also where these pages say `helm upgrade`. Without the file of the profile, Helm takes away what it brought, the backup included.

[Settings](./settings.md) lists what else you can change.

## Another cluster

| Your cluster has | What differs |
| --- | --- |
| Another ingress controller | Name its class in `ingress.className` and in the ClusterIssuer. Leave out `fileHost`, and let the controller add the header `X-Content-Type-Options: nosniff` to answers of the file host. Allow uploads of 1 GB that take 15 minutes; `ingress.annotations` takes the annotations for it. |
| The Gateway API | Set `ingress.enabled: false`, `gateway.enabled: true`, and your gateway in `gateway.parentRefs`. The certificates belong to the gateway. |
| Certificates of your own | Leave out cert-manager and the annotation. Create both Secrets in `ingress.tlsSecrets` with `kubectl create secret tls`. |
| No default StorageClass | Name one in `postgres.storage.storageClass` and `objectStore.storage.storageClass`. |
| PostgreSQL, S3 or NATS already | Use them instead of those of the chart: [data stores of your own](./production.md#data-stores-of-your-own). |
| ArgoCD | Use the chart `nacho` from the repository `ghcr.io/u-nik/nacho-chat` with the same values. |

Every value is described in the [values.yaml](https://github.com/u-nik/nacho-chat/blob/main/.infra/values.yaml) of the chart.

## If something does not work

| What you see | What to do |
| --- | --- |
| Helm says that an API is missing | The operator named in the message is not installed yet. |
| A pod stays `Pending` | `kubectl describe pod` names the reason: mostly no StorageClass, or too little memory. |
| A pod shows `CreateContainerConfigError` | A Secret is missing, mostly `nacho-smtp`. |
| The browser warns about the certificate | `kubectl get certificates,challenges --namespace nacho`. Mostly a host name does not point to the cluster yet, or port 80 is closed. |
| No email arrives | `kubectl logs deploy/nacho-worker --namespace nacho` shows what the SMTP server answers. |

## Related pages

- [Backup and restore](./backup.md): set it up before people rely on Nacho.
- [Production on Kubernetes](./production.md)
- [Updates and maintenance](./maintenance.md)
