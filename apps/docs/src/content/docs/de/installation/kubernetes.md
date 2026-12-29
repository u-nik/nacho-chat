---
title: Auf Kubernetes mit Helm installieren
description: Nacho Schritt für Schritt mit dem Helm-Chart auf einem Kubernetes-Cluster installieren, auf einem kleinen k3s oder einem vorhandenen Cluster.
---

Der Helm-Chart installiert alles, was zu Nacho gehört: die Anwendung, PostgreSQL, NATS und einen Speicher für Dateien. Diese Schritte beschreiben den kleinsten Aufbau mit einem Pod je Komponente. Er passt auf einen einzelnen Node; [Produktion auf Kubernetes](./production.md) baut darauf auf.

## Bevor du anfängst

- Ein Kubernetes-Cluster ab Version 1.34 mit einer Standard-StorageClass, dazu `kubectl` und `helm` auf deinem Computer.
- Ein Ingress-Controller. Die Schritte benutzen Traefik, das [k3s](https://docs.k3s.io/quick-start) mitbringt; was sonst anders ist, steht unter [Ein anderer Cluster](#ein-anderer-cluster).
- Zwei Hostnamen, die auf den Ingress-Controller zeigen, hier `chat.example.com` und `files.chat.example.com`.
- Adresse und Zugangsdaten eines SMTP-Servers.

## Den Cluster vorbereiten

Überspringe, was dein Cluster schon hat.

1. Installiere [CloudNativePG](https://cloudnative-pg.io), das PostgreSQL betreibt. Mit dieser Version ist Nacho getestet:

   ```sh
   helm install cnpg cloudnative-pg --repo https://cloudnative-pg.github.io/charts --version 0.29.2 \
     --namespace cnpg-system --create-namespace --wait
   ```

2. Installiere den [cert-manager](https://cert-manager.io), der die Zertifikate holt:

   ```sh
   helm install cert-manager cert-manager --repo https://charts.jetstack.io \
     --namespace cert-manager --create-namespace --set crds.enabled=true --wait
   ```

3. Lass den cert-manager Let's Encrypt benutzen und Traefik bei großen Uploads 15 Minuten warten. Speichere das als `cluster.yaml`, trage deine E-Mail-Adresse ein und führe `kubectl apply -f cluster.yaml` aus:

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
   # Nur bei k3s: die Einstellungen des mitgelieferten Traefik.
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

## Nacho installieren

1. Lege den Namespace an und das Secret mit den Zugangsdaten des SMTP-Servers. Alle anderen Passwörter und Schlüssel erzeugt der Chart.

   ```sh
   kubectl create namespace nacho
   kubectl create secret generic nacho-smtp --namespace nacho \
     --from-literal=username='chat@example.com' --from-literal=password='…'
   ```

2. Speichere deine Einstellungen als `values.yaml`:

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
     nosniff: true   # nur mit Traefik

   smtp:
     host: smtp.example.com
     port: 587
     from: chat@example.com
   ```

3. Installiere den Chart:

   ```sh
   helm install nacho oci://ghcr.io/u-nik/nacho-chat/nacho --namespace nacho --values values.yaml
   ```

4. Warte, bis Nacho läuft, das dauert ein bis zwei Minuten, und teste die Installation:

   ```sh
   kubectl wait deployment --all --for=condition=Available --namespace nacho --timeout=5m
   helm test nacho --namespace nacho --logs
   ```

5. Öffne `https://chat.example.com`, [erstelle deinen Account](../start/account.md) und deinen ersten [Space](../start/spaces.md). Schreib eine Nachricht und lade eine Datei hoch: Dann weißt du, dass E-Mails, beide Hostnamen und der Speicher funktionieren.

Die erzeugten Passwörter und Schlüssel gibt es nur im Cluster. [Kopiere sie](./backup.md#die-secrets-aufbewahren) an einen sicheren Ort.

## Festlegen, wer sich registrieren darf

Am Anfang kann jeder, der die Adresse öffnen kann, einen Account erstellen. Um das einzuschränken, ergänze `values.yaml`:

```yaml
registration:
  mode: domains
  domains: [example.com]
```

Jede Änderung an `values.yaml` wirkt nach diesem Befehl. Die installierte Version zeigt `helm list --namespace nacho`; ohne `--version` aktualisiert der Befehl Nacho zugleich auf die neueste.

```sh
helm upgrade nacho oci://ghcr.io/u-nik/nacho-chat/nacho --namespace nacho --values values.yaml \
  --version <installierte Version>
```

Mit dem [Produktionsprofil](./production.md#das-produktionsprofil) nimm stattdessen immer den Befehl von dort, auch wo diese Seiten `helm upgrade` sagen. Ohne die Datei des Profils entfernt Helm, was es gebracht hat, auch die Sicherung.

Was du sonst noch ändern kannst, steht unter [Einstellungen](./settings.md).

## Ein anderer Cluster

| Dein Cluster hat | Was anders ist |
| --- | --- |
| Einen anderen Ingress-Controller | Nenne seine Klasse in `ingress.className` und im ClusterIssuer. Lass `fileHost` weg und lass den Controller den Header `X-Content-Type-Options: nosniff` an die Antworten des Hostnamens für Dateien hängen. Erlaube Uploads von 1 GB, die 15 Minuten dauern; die Annotationen dafür gehören in `ingress.annotations`. |
| Die Gateway API | Setze `ingress.enabled: false`, `gateway.enabled: true` und dein Gateway in `gateway.parentRefs`. Die Zertifikate gehören zum Gateway. |
| Eigene Zertifikate | Lass cert-manager und die Annotation weg. Lege die beiden Secrets aus `ingress.tlsSecrets` mit `kubectl create secret tls` an. |
| Keine Standard-StorageClass | Nenne eine in `postgres.storage.storageClass` und `objectStore.storage.storageClass`. |
| Schon PostgreSQL, S3 oder NATS | Benutze sie statt derer des Charts: [Eigene Datenspeicher](./production.md#eigene-datenspeicher). |
| ArgoCD | Benutze den Chart `nacho` aus dem Repository `ghcr.io/u-nik/nacho-chat` mit denselben Werten. |

Alle Werte beschreibt die [values.yaml](https://github.com/u-nik/nacho-chat/blob/main/.infra/values.yaml) des Charts (auf Englisch).

## Wenn etwas nicht funktioniert

| Was du siehst | Was du tun kannst |
| --- | --- |
| Helm meldet, dass eine API fehlt | Der Operator, den die Meldung nennt, ist noch nicht installiert. |
| Ein Pod bleibt `Pending` | `kubectl describe pod` nennt den Grund: meist fehlt eine StorageClass oder Arbeitsspeicher. |
| Ein Pod zeigt `CreateContainerConfigError` | Ein Secret fehlt, meist `nacho-smtp`. |
| Der Browser warnt vor dem Zertifikat | `kubectl get certificates,challenges --namespace nacho`. Meist zeigt ein Hostname noch nicht auf den Cluster, oder Port 80 ist zu. |
| Es kommt keine E-Mail an | `kubectl logs deploy/nacho-worker --namespace nacho` zeigt, was der SMTP-Server antwortet. |

## Verwandte Seiten

- [Sichern und wiederherstellen](./backup.md): Richte das ein, bevor sich Leute auf Nacho verlassen.
- [Produktion auf Kubernetes](./production.md)
- [Aktualisieren und warten](./maintenance.md)
