# Betrieb

Wie eine Umgebung von Nacho entsteht, läuft und nach einem Verlust wieder aufgebaut wird. Was gebaut wird und
warum, steht in der [Spezifikation](specification.md); sie gilt bei jedem Widerspruch. Diese Anleitung ist ein
Vorschlag aus M5: Geprobt ist alles hier nur im lokalen Cluster, eine Produktionsumgebung gibt es noch nicht.

In den Befehlen steht `kubectl` für den Kontext der Umgebung und den Namespace `nacho`, etwa
`kubectl --context prod --namespace nacho`.

## Was der Cluster mitbringen muss

Der Chart legt nur die Anwendung und ihre Datenspeicher an (Spezifikation 7.1). Vorher muss es geben:

| Baustein | Wofür | Lokal mit |
|---|---|---|
| Mindestens vier Knoten | Die zwei Instanzen von PostgreSQL liegen auf verschiedenen Knoten. Der Speicher der Sicherung liegt auf keinem davon und nicht neben dem einen Pod der Dateien (`backup.store.separateNodes: required`); neben einem Pod eines Verbunds darf er stehen. Die Pods eines Verbunds liegen auf verschiedenen Knoten (`objectStore.replicas: 4`, `objectStore.separateNodes: required`). Mit weniger Knoten bleibt ein Pod `Pending`, im ungünstigen Fall der Speicher der Sicherung, und mit ihm das Archiv des WAL | einem Knoten, `preferred` |
| StorageClass mit replizierten Volumes | Datenbank, Dateien, Sicherung (7.3). Ein Verbund für die Dateien trägt seine Redundanz selbst und kommt mit Volumes aus, die nur auf ihrem Knoten liegen (`objectStore.storage.storageClass`) | local-path |
| Netzwerk-Plugin, das NetworkPolicies durchsetzt | `networkPolicies` (7.1); ohne bleiben sie wirkungslos | kindnet |
| Traefik als Ingress-Controller | Middleware für die Grenze je IP-Adresse; `readTimeout` des Entrypoints von mindestens 15 Minuten für Uploads (5.10) | Chart 43.0.1 |
| cert-manager | Zertifikate der drei Hostnamen; das Plugin Barman Cloud braucht ihn ebenso | v1.21.3 |
| CloudNativePG mit dem Plugin Barman Cloud im Namespace `cnpg-system` | Datenbank und ihre Sicherung | Chart 0.29.2, Plugin 0.9.0 |
| External Secrets mit einem ClusterSecretStore für OpenBao | alle Secrets (unten) | feste Entwicklungswerte |
| Prometheus Operator, kube-state-metrics, Alertmanager, Grafana mit dem Sidecar für Dashboards | `observability` (4.4), etwa kube-prometheus-stack im Namespace `monitoring` | nichts |
| metrics-server und prometheus-adapter | Autoskalierung nach CPU, Verbindungen und Rückstand (7.1) | nichts |
| Tempo oder ein OpenTelemetry Collector mit OTLP über HTTP | `observability.traces` (4.4) | nichts |

Der Namespace trägt Pod Security „restricted“; ihn legt an, wer den Cluster einrichtet, nicht der Chart:

```sh
kubectl create namespace nacho
kubectl label namespace nacho pod-security.kubernetes.io/enforce=restricted pod-security.kubernetes.io/warn=restricted
```

Die Zertifikate stellt cert-manager aus, je Hostname ein Certificate im Namespace. Die Ingresse nennen nur den Namen
des Secrets (`ingress.tlsSecrets`); eine Annotation für cert-manager am Ingress passt nicht, weil sich mehrere
Ingresse einen Hostnamen teilen:

```yaml
apiVersion: cert-manager.io/v1
kind: Certificate
metadata:
  name: nacho-app-tls
  namespace: nacho
spec:
  secretName: nacho-app-tls
  dnsNames: [app.nacho.example]
  issuerRef: { kind: ClusterIssuer, name: letsencrypt }
```

Ebenso `nacho-auth-tls` und `nacho-files-tls`. Prüft der Issuer über HTTP-01, legt cert-manager dafür einen Solver im
Namespace an; die NetworkPolicy `nacho-acme-http01-solver` lässt den Ingress-Controller zu ihm, alles andere hält die
Grundsperre fern.

Für die Autoskalierung nach Verbindungen und Rückstand braucht prometheus-adapter zwei Regeln (in den Values seines
Charts). Der Rückstand ist eine Zahl je Namespace, nicht je Pod: Jeder Pod von `worker` zählt die ganze
Warteschlange, deshalb je Warteschlange der höchste Wert und dann die Summe (7.1).

```yaml
rules:
  custom:
    - seriesQuery: 'nacho_realtime_connections{namespace!="",pod!=""}'
      resources:
        overrides:
          namespace: { resource: namespace }
          pod: { resource: pod }
      metricsQuery: 'sum by (<<.GroupBy>>) (<<.Series>>{<<.LabelMatchers>>})'
  external:
    - seriesQuery: 'nacho_jobs_waiting{namespace!=""}'
      resources:
        overrides:
          namespace: { resource: namespace }
      metricsQuery: 'sum by (namespace) (max by (namespace, queue) (<<.Series>>{<<.LabelMatchers>>}))'
```

Ohne den Adapter bleiben `autoscaling.realtime.targetConnections` und `autoscaling.worker.targetWaitingJobs` auf 0;
dann skalieren die Rollen nur nach CPU. Ein `realtime`-Pod hält höchstens `realtime.maxConnections` Verbindungen
(5000) und weist weitere ab; ohne die Metrik der Verbindungen muss `autoscaling.realtime.minReplicas` deshalb für
alle Browser reichen, die zugleich offen sind.

## Values

[`values.production.yaml`](values.production.yaml) ist der Ausgangspunkt: Hostnamen, Zertifikate, Autoskalierung,
SMTP, das Ziel der Kopie außerhalb, External Secrets und der Observability-Stack. Die echte Datei liegt im Repository
der Umgebung, aus dem ArgoCD ausrollt (7.5), nicht hier. `task chart:check` prüft den Chart mit dem Beispiel, damit es
zum Chart passt.

Die Vorgaben in [`.infra/values.yaml`](../.infra/values.yaml) sind die der Produktion; jeder Schalter ist dort
beschrieben. Vor der ersten Installation festzulegen:

- `hosts`: Die Domain ist offen (Spezifikation 10, Frage 3).
- `backup.offsite`: Das Ziel ist offen (10, Frage 1). Ohne Ziel bleibt `enabled: false`, und die Sicherung liegt nur
  im Cluster (7.4).
- `keycloak.identityProviders`: Google und Microsoft erst, wenn die Anwendungen dort angelegt sind (10, Frage 4).
- `smtp`: Host, Port und Absender des Anbieters.

## Secrets in OpenBao

Mit `externalSecrets.enabled` legt der Chart je Secret ein ExternalSecret an. Es übernimmt alle Felder des Eintrags
`<externalSecrets.prefix>/<Name des Secrets>` aus dem Store `externalSecrets.storeRef`, in der Vorgabe
`nacho/nacho-app` und so weiter aus dem ClusterSecretStore `openbao`. Wie der Store OpenBao erreicht und sich dort
anmeldet, legt der Cluster fest; der Chart kennt nur seinen Namen. Angelegt werden nur die Secrets, die die übrigen
Schalter brauchen.

| Eintrag | Felder | Woher |
|---|---|---|
| `nacho/nacho-app` | `NACHO_SECRET_KEYS`, `NACHO_OIDC_CLIENT_SECRET`, `NACHO_KEYCLOAK_ADMIN_CLIENT_SECRET` | Die Schlüssel der Sessions: 32 Byte in Base64, mehrere durch Komma getrennt (5.3). Die beiden Client-Secrets frei gewählt; keycloak-config-cli trägt sie im Realm ein |
| `nacho/nacho-db-app` | `username` = `nacho_app`, `password` | frei gewählt |
| `nacho/nacho-db-migrate` | `username` = `nacho_migrate`, `password` | frei gewählt |
| `nacho/nacho-db-keycloak` | `username` = `keycloak`, `password` | frei gewählt |
| `nacho/nacho-keycloak-admin` | `username`, `password` | der erste Admin von Keycloak im Realm `master`; mit ihm richtet keycloak-config-cli den Realm ein |
| `nacho/nacho-object-store` | `accessKey`, `secretKey` | für den Speicher des Charts frei gewählt, sonst vom S3-Dienst |
| `nacho/nacho-backup-store` | `accessKey`, `secretKey` | ebenso, für den Speicher der Sicherung |
| `nacho/nacho-backup-offsite` | `accessKey`, `secretKey`, `cryptPassword`, `cryptSalt` | Zugang vom Ziel außerhalb; die beiden Schlüssel von rclone crypt frei gewählt (nur mit `backup.offsite.enabled`) |
| `nacho/nacho-smtp` | `username`, `password` | vom SMTP-Anbieter (nur mit `smtp.auth`) |
| `nacho/nacho-push` | `vapidPrivateKey` | der private Schlüssel für Web Push (nur mit `push.enabled`) |
| `nacho/nacho-captcha` | `hmacKey` | frei gewählt (nur mit `keycloak.captcha.enabled`) |
| `nacho/nacho-identity-providers` | `googleClientSecret`, `microsoftClientSecret` | aus den Konsolen von Google und Microsoft (nur, wenn einer eingeschaltet ist) |

Die Werte entstehen am besten dort, wo sie hingehören, ohne Umweg über eine Datei. Mit der CLI von OpenBao und einem
KV-Speicher der Version 2 unter `secret` (der Pfad hängt vom Store ab):

```sh
bao kv put -mount=secret nacho/nacho-app \
  NACHO_SECRET_KEYS="$(openssl rand -base64 32)" \
  NACHO_OIDC_CLIENT_SECRET="$(openssl rand -hex 32)" \
  NACHO_KEYCLOAK_ADMIN_CLIENT_SECRET="$(openssl rand -hex 32)"
bao kv put -mount=secret nacho/nacho-db-app username=nacho_app password="$(openssl rand -hex 32)"
bao kv put -mount=secret nacho/nacho-captcha hmacKey="$(openssl rand -hex 32)"
# Web Push: die 32 Byte eines privaten Schlüssels auf P-256 in base64url.
bao kv put -mount=secret nacho/nacho-push vapidPrivateKey="$(openssl ecparam -name prime256v1 -genkey -noout \
  | openssl ec -outform DER 2>/dev/null | dd bs=1 skip=7 count=32 2>/dev/null | base64 | tr '+/' '-_' | tr -d '=')"
```

Die Schlüssel von rclone crypt (`cryptPassword`, `cryptSalt`) gehören zusätzlich an einen Ort außerhalb des Clusters
und außerhalb von OpenBao, etwa versiegelt in einen Passwort-Tresor: Ohne sie ist die Kopie außerhalb nicht lesbar,
und gerade wenn der Cluster verloren ist, braucht man sie (7.4).

Ob ein Secret angekommen ist, sagt der Status seines ExternalSecret, ohne einen Wert zu zeigen:

```sh
kubectl get externalsecrets
```

`SecretSynced` in jeder Zeile heißt, alle Secrets stehen.

## Erste Installation

1. Cluster und Namespace wie oben; die Einträge in OpenBao anlegen.
2. Die Values der Umgebung in deren Repository legen und die Application in ArgoCD anlegen. Ohne ArgoCD geht auch
   `helm upgrade --install nacho .infra --namespace nacho --values <Datei>`.
3. Warten, bis alles bereit ist. Pods, die ein Secret brauchen, warten, bis External Secrets es angelegt hat;
   CloudNativePG legt die Datenbank an, die drei Rollen migrieren sie in ihrem Init-Container, und keycloak-config-cli
   richtet den Realm nach dem Ausrollen ein (Hook `PostSync` in ArgoCD, `post-install` in Helm).

   ```sh
   kubectl get externalsecrets,clusters.postgresql.cnpg.io,pods
   ```
4. Einmal registrieren, einen Space anlegen, eine Nachricht senden und eine Datei hochladen. Die Datei muss nach
   wenigen Sekunden geprüft sein; bleibt sie bei „Wird geprüft …“, hat `clamd` noch keine Signaturen
   (`kubectl logs deploy/nacho-clamd -c freshclam`).
5. Die Sicherung gleich prüfen, statt auf die erste Nacht zu warten: eine Vollsicherung, ein Abgleich der Dateien
   und die Probe der Wiederherstellung.

   ```sh
   kubectl apply -f - <<'EOF'
   apiVersion: postgresql.cnpg.io/v1
   kind: Backup
   metadata:
     name: nacho-postgres-first
   spec:
     cluster: { name: nacho-postgres }
     method: plugin
     pluginConfiguration: { name: barman-cloud.cloudnative-pg.io }
   EOF
   kubectl wait backup/nacho-postgres-first --for=jsonpath='{.status.phase}'=completed --timeout=10m
   kubectl create job --from=cronjob/nacho-backup-files nacho-backup-files-first
   kubectl create job --from=cronjob/nacho-restore-check nacho-restore-check-first
   kubectl wait job/nacho-restore-check-first --for=condition=complete --timeout=1h
   ```

   Mit `backup.offsite.enabled` ebenso `cronjob/nacho-backup-offsite`.
6. In Grafana das Dashboard „Nacho“ öffnen; in Prometheus unter Alerts stehen die Regeln der Gruppe `nacho.*`.

## Upgrades

Ein Upgrade ist ein neuer Stand der Values (oder des Charts) im Repository der Umgebung; ArgoCD rollt ihn aus. Die
Rollen wechseln Pod für Pod. Der erste neue Pod jeder Rolle migriert die Datenbank, die anderen warten darauf
(`apps/server/internal/migrate`). Schemaänderungen folgen Expand/Contract (4.4), damit der vorige Build mit dem neuen
Schema weiterläuft. Verbindungen zu `realtime` ziehen gestaffelt um (5.8), Sitzungen bleiben.

Ein neues Image von PostgreSQL kann eine neue Version von ICU mitbringen. PostgreSQL schreibt dann bei jeder Liste nach
Namen eine Warnung ins Log: `collation "name_order" has version mismatch`. Kein Index hängt an dieser Sortierfolge
(Spezifikation 5.6); es genügt, als Owner der Datenbank die Version nachzutragen:
`ALTER COLLATION name_order REFRESH VERSION;`. Bis dahin ordnen die Listen nach den Regeln der neuen Version.

`objectStore.replicas` gilt ab der ersten Installation (Spezifikation 7.1). Der Umstieg von einem Pod auf einen
Verbund ist ein Umzug der Dateien, am besten in einem Wartungsfenster ohne Uploads: den Abgleich in die Sicherung
laufen lassen (`kubectl create job --from=cronjob/nacho-backup-files nacho-backup-files-manual`), den automatischen Sync
von ArgoCD aussetzen (wie unter „Die Datenbank ist falsch oder verloren“), StatefulSet und Volume von
`nacho-object-store` löschen, mit `replicas: 4` ausrollen und den Sync wieder einschalten, `api` neu starten, damit sie den Bucket anlegt, und die
Dateien zurückkopieren wie unter „Der Speicher der Dateien ist verloren“. Beim Start warnt jeder Pod eines Verbunds
mit `Detected multi-drive local set host failure risk`; RustFS meldet das für jeden Verbund, es sagt nichts über
dessen Aufbau.

Offen ist noch, dass im Rollout jeder Pod von `api` nur die Dateien des Web-Clients seines eigenen Builds ausliefert
(Spezifikation 9, „Dateien des Clients über ein Release hinweg“). Das muss vor dem zweiten Release gelöst sein.

## Schlüssel wechseln

Ein neuer Wert in OpenBao erreicht das Secret beim nächsten Abgleich (`externalSecrets.refreshInterval`, eine Stunde)
oder sofort mit

```sh
kubectl annotate externalsecret nacho-app force-sync="$(date +%s)" --overwrite
```

und die Pods erst bei ihrem nächsten Start (`kubectl rollout restart deployment/<name>`). Je Secret gilt:

- `NACHO_SECRET_KEYS`: in drei Releases, weil während eines Rollouts Pods beider Stände nebeneinander laufen
  (5.3). Erst den neuen Schlüssel ans Ende der Liste, dann nach vorn, und den alten erst nach 30 Tagen entfernen;
  wer ihn früher entfernt, meldet alle ab, deren Token noch mit ihm verschlüsselt ist.
- `NACHO_OIDC_CLIENT_SECRET` und `NACHO_KEYCLOAK_ADMIN_CLIENT_SECRET`: keycloak-config-cli trägt den neuen Wert beim
  nächsten Sync im Realm ein; bis die Rollen neu gestartet sind, scheitern ihre Anfragen an Keycloak.
- `vapidPrivateKey`: Mit einem neuen Schlüssel verliert jeder Browser sein Abo und meldet sich beim nächsten Öffnen
  der Anwendung neu an (7.1). Nur wechseln, wenn der alte bekannt geworden ist.
- `cryptPassword` und `cryptSalt`: nie wechseln. Die Kopie außerhalb ist mit ihnen verschlüsselt, ein neuer Wert
  machte sie unlesbar. Wenn es sein muss, ein neues Ziel mit neuen Schlüsseln anlegen und das alte erst löschen, wenn
  das neue 30 Tage umfasst.
- Passwörter der Datenbank: CloudNativePG setzt die von `nacho_app` und `keycloak` aus ihren Secrets, sobald diese
  sich ändern; danach die Rollen und Keycloak neu starten. Geprobt ist das noch nicht.

## Alarme

Jeder Alarm sagt in seiner Beschreibung, was er bedeutet; hier steht, wo man zuerst nachsieht. `critical` weckt
jemanden, `warning` gehört in den nächsten Arbeitstag, `info` nur aufs Dashboard (4.4). Logs von Nacho sind JSON,
mit `requestId` je Anfrage und `traceId`, wenn die Anfrage eine Spur hat; mit der `traceId` findet Grafana die Spur in
Tempo.

| Alarm | Zuerst |
|---|---|
| NachoDeploymentUnavailable | `kubectl describe deployment/<name>` und die Ereignisse der Pods. Bei `nacho-clamd` die Logs von `freshclam`: Ohne Signaturen, die höchstens zwei Tage alt sind, meldet sich `clamd` nicht bereit |
| NachoStoreUnavailable, NachoStoreDegraded | `kubectl get pods -l app.kubernetes.io/component=object-store` (oder `backup-store`) und die Ereignisse der Pods. Einen Pod auf einem ausgefallenen Knoten ersetzt Kubernetes erst, wenn der Knoten den Taint `node.kubernetes.io/out-of-service` trägt oder entfernt ist. Was ein Pod eines Verbunds verpasst hat, holt er nach seiner Rückkehr selbst nach. Liegt sein Volume nur auf dem verlorenen Knoten (knotenlokale StorageClass), bleibt der neue Pod `Pending`, bis PVC und PV gelöscht sind (`kubectl delete pvc data-nacho-object-store-<n>`); dann startet er mit leerem Laufwerk, und der Verbund füllt es wieder |
| NachoMetricsMissing | Läuft der Pod? Lässt die NetworkPolicy Prometheus herein (`networkPolicies.monitoring`)? |
| NachoServerErrors | Logs von `api` mit dem Level `ERROR`; die `requestId` aus einer Fehlermeldung im Client führt zur Anfrage |
| NachoSlowResponses | Die Spuren der langsamen Route in Tempo zeigen, welche Abfrage dauert; dazu Last und Verbindungen von PostgreSQL |
| NachoRateLimited | Welche Accounts gebremst werden, steht im Log von `api`. Ein Skript, ein Fehler im Client oder zu enge Grenzen (5.7) |
| NachoNATSDisconnected, NachoEventsLost | Pods und Logs von `nacho-nats`; die Rollen verbinden sich von selbst neu |
| NachoSlowClients | Meist Last auf `realtime` oder schlechte Netze; zusammen mit der Zahl der Verbindungen ansehen |
| NachoRealtimeFull | Die Pods halten `realtime.maxConnections` Verbindungen und die Autoskalierung keine weiteren: `kubectl get hpa nacho-realtime`. `autoscaling.realtime.maxReplicas` erhöhen; eine höhere Grenze braucht mehr Speicher (rund 120 KB je Verbindung) |
| NachoPresenceFailing | Logs von `realtime`, `worker` und `nacho-nats`: Der Speicher liegt in JetStream von NATS (5.8) |
| NachoJobsBehind | Rückstand je Warteschlange auf dem Dashboard; mehr Pods von `worker` helfen, solange PostgreSQL nicht der Engpass ist |
| NachoJobsNotCounted | Logs von `worker`; meist erreicht er die Datenbank nicht |
| NachoJobsDiscarded | Was der Job tun sollte, steht in 5.9. Den Fehler des letzten Versuchs zeigt die Tabelle `river.river_job` (`errors` der Zeilen mit `state = 'discarded'`). Scheitert `file_scan` an `object does not exist`, fehlt das Objekt einer Datei, die auf ihre Prüfung wartet: Es aus der Sicherung zurückholen (Der Speicher der Dateien ist verloren), der Schlüssel steht in `files.object_key`. Bis dahin bleibt die Datei gesperrt, `file_cleanup` trägt den Scan nach jedem Aufgeben neu ein, und der Alarm schweigt erst, wenn das Objekt wieder da ist oder die Nachricht gelöscht |
| NachoScansFailing | Logs von `nacho-clamd` und `worker`; neue Dateien bleiben bis dahin gesperrt |
| NachoBackupJobFailed, NachoBackupOverdue | `kubectl logs job/<letzter Job des CronJob>`; den Lauf mit `kubectl create job --from=cronjob/<name> <name>-manual` wiederholen. Zeigt `kubectl get cronjobs` ihn als angehalten (`SUSPEND True`), ist kein Lauf gescheitert: ihn mit `kubectl patch cronjob <name> -p '{"spec":{"suspend":false}}'` wieder einschalten |
| NachoRestoreCheckOverdue | Ebenso für `nacho-restore-check`. Eine Kopie `nacho-restore-copy`, die ein abgebrochener Lauf liegen ließ, entfernt der nächste Lauf zu Beginn selbst; bis dahin belegt sie ein Volume |
| NachoDatabaseBackupOverdue, NachoDatabaseBackupFailed | `kubectl get backups` und der Status des jüngsten; Logs des Plugins in `cnpg-system`. Nach der ersten Installation und nach einem Neuaufbau schlägt Overdue an, bis die erste Vollsicherung da ist: Sie gleich anstoßen (Erste Installation, Schritt 5) |
| NachoWALArchivingFailing | Erreicht PostgreSQL den Speicher der Sicherung (`kubectl get pods -l app.kubernetes.io/component=backup-store`)? Ist dort Platz? Das WAL füllt sonst das Volume der Datenbank |
| NachoSignInErrors | Die Ereignisse des Realms (30 Tage): wer, von wo, welcher Fehler (5.3). Die Admin-Konsole ist in Produktion nicht erreichbar (`keycloak.exposeAdmin: false`); `kcadm.sh` im Pod liest sie mit dem Admin-Zugang aus dessen Umgebung, ohne ihn auszugeben (Befehl unter der Tabelle) |

Die Fehler bei der Anmeldung seit heute früh (UTC), im Pod von Keycloak gelesen:

```sh
kubectl exec deploy/nacho-keycloak -c keycloak -- sh -c '
  kc=/opt/keycloak/bin/kcadm.sh; conf=/tmp/kcadm.config
  $kc config credentials --config $conf --server http://localhost:8080 --realm master \
    --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" >/dev/null 2>&1 &&
  $kc get events --config $conf -r nacho -q type=LOGIN_ERROR -q dateFrom=$(date -u +%F) \
    --fields time,type,clientId,ipAddress,error --limit 100
  rm -f $conf'
```

## Wiederherstellung

Was die Sicherung enthält und wie oft, steht in 7.4. Drei Fälle:

### Die Datenbank ist falsch oder verloren

Ein Bedienfehler, eine kaputte Migration oder ein verlorenes Volume: Der Cluster `nacho-postgres` wird aus der
Sicherung neu aufgebaut, auf einen Zeitpunkt der letzten `backup.retentionDays` Tage (Vorgabe 30). Dateien müssen
für einen Zeitpunkt der letzten 30 Tage nicht zurück: Ein Objekt wird nie überschrieben und erst 30 Tage nach dem
Löschen entfernt, die Datenbank findet also jede Datei, auf die sie verweist (7.4). Liegt der Zeitpunkt weiter
zurück, siehe Schritt 4.

Läuft die Umgebung über ArgoCD mit automatischem Sync, diesen zuerst aussetzen (`spec.syncPolicy.automated` der
Application entfernen oder `argocd app set nacho --sync-policy none`) und erst nach Schritt 3 wieder einschalten.
Sonst stellt ArgoCD die Zahl der Pods zurück und legt den gelöschten Cluster aus den alten Values sofort leer neu
an; der Aufbau aus der Sicherung wirkt dann nicht mehr, denn er gilt nur beim Anlegen.

1. Den Zeitpunkt festlegen, kurz vor dem Fehler. Die Anwendung und Keycloak stilllegen, damit niemand mehr schreibt;
   Keycloak geht mit zurück, denn seine Datenbank liegt im selben Cluster:
   ```sh
   kubectl scale deployment nacho-api nacho-realtime nacho-worker nacho-keycloak --replicas=0
   ```
   Mit Autoskalierung zuerst `autoscaling.<rolle>.enabled: false` und `replicas: 0` in den Values der Umgebung
   und ausrollen, sonst startet der Autoscaler die Pods wieder.
2. Den alten Cluster entfernen. Die Sicherung bleibt im eigenen Speicher; die Volumes der Datenbank gehen mit.
   ```sh
   kubectl delete cluster nacho-postgres
   ```
3. In den Values den Aufbau aus der Sicherung einschalten. Der neue Cluster schreibt in einen neuen Ordner der
   Sicherung; der alte bleibt, wie er ist:
   ```yaml
   postgres:
     recovery:
       enabled: true
       serverName: nacho-postgres      # wohin der alte Cluster schrieb: sein backup.serverName
       targetTime: "2026-12-06 09:55:00+01:00"
   backup:
     serverName: nacho-postgres-2
   ```
4. Ausrollen und warten, bis der Cluster bereit ist (`kubectl get cluster nacho-postgres`). Das Ausrollen bringt
   Keycloak und die Anwendung mit der Zahl von Pods aus den Values zurück, alle zugleich; mit Autoskalierung die
   Werte aus Schritt 1 zurücknehmen und noch einmal ausrollen. Was nach dem Zeitpunkt geschah, gilt nicht mehr:
   Nachrichten, Registrierungen, Anmeldungen, auch gelöschte Spaces. Gelöschte Accounts bleiben gelöscht: Eine
   Markierung im Speicher der Dateien hält jede Löschung fest, und `worker` beginnt beim Start jede neu, die die
   Datenbank vergessen hat, auch bei Keycloak (Spezifikation 7.4). In den Sekunden bis dahin kann sich ein solcher
   Account noch anmelden; die neu begonnene Löschung beendet auch diese Sitzung. Steht danach im Log von `worker`
   `a deletion done again leaves a space without an active owner`, hat der genannte Space keinen aktiven Owner mehr;
   dort einem Mitglied die Rolle `owner` geben (`memberships.role`).

   Liegt der Zeitpunkt mehr als 30 Tage zurück, hat der Speicher der Dateien Objekte schon entfernt, auf die die
   Datenbank wieder verweist; ihre Nachrichten zeigen sie als nicht verfügbar. Sie liegen in der Sicherung unter
   `nacho-files/deleted/<Tag>`: die Tage ab dem Zeitpunkt zurückkopieren wie unter „Der Speicher der Dateien ist
   verloren“, nur die mit `deleted/`.
5. Sofort eine Vollsicherung wie bei der ersten Installation: Im neuen Ordner liegt sonst bis zur Nacht keine, und
   `NachoDatabaseBackupOverdue` schlägt an. Danach die Probe der Wiederherstellung.
6. Die Werte unter `postgres.recovery` bleiben stehen; sie wirken nur beim Anlegen. Den alten Ordner der Sicherung
   (`s3://nacho-db/nacho-postgres/`) erst löschen, wenn der neue 30 Tage umfasst.

### Der Speicher der Dateien ist verloren

Der Abgleich hat jede Datei in `nacho-files/current` und was seither verschwand in `nacho-files/deleted/<Tag>`. Mit
rclone aus einem Pod, der beide Speicher erreicht, alles zurück in den Bucket der Dateien kopieren, zuerst das
Gelöschte, dann den letzten Stand; vorhandene Objekte bleiben, wie sie sind:

```sh
rclone copy backup:nacho-files/deleted/<Tag> files:nacho --ignore-existing   # je Tag
rclone copy backup:nacho-files/current files:nacho --ignore-existing
```

Die Remotes `backup:` und `files:` sind wie im CronJob `nacho-backup-files` eingerichtet; ihn als Vorlage nehmen
(`kubectl get cronjob nacho-backup-files -o yaml`). Dateien, die nach dem letzten Abgleich hochgeladen wurden, sind
verloren; ihre Nachrichten zeigen sie als nicht verfügbar. Wartete eine davon noch auf ihre Prüfung, versucht
`file_scan` es weiter, und NachoJobsDiscarded schlägt an, bis die Nachricht gelöscht ist. Objekte, auf die keine Zeile
mehr zeigt, schaden nicht.

### Der Cluster ist verloren

Nur die Kopie außerhalb hilft (`backup.offsite`). Sie ist mit rclone crypt verschlüsselt; CloudNativePG liest sie
so nicht. Der Weg, Vorschlag und nicht geprobt:

1. Von einem Rechner des Betriebs die Kopie entschlüsselt in einen S3-Speicher holen, den der neue Cluster
   erreicht. Das Remote `offsite:` ist eingerichtet wie im CronJob `nacho-backup-offsite` (crypt über dem Ziel, mit
   `cryptPassword` und `cryptSalt` aus dem Tresor), `restore:` ist der neue Speicher:
   ```sh
   rclone copy offsite:nacho-db restore:nacho-db
   rclone copy offsite:nacho-files restore:nacho-files
   ```

   Die Kopie ist ein Spiegel: Wurde die Sicherung im Cluster vor dem Verlust geleert oder beschädigt, hat der
   nächste Lauf das übernommen, und die alten Stände hält nur noch die Objektsperre als frühere Versionen. Dann mit
   `--s3-version-at "<Zeitpunkt vor dem Schaden>"` kopieren; rclone liest damit die Versionen, die zu diesem
   Zeitpunkt galten.
2. Einen neuen Cluster einrichten wie bei der ersten Installation, mit denselben Einträgen in OpenBao. Die Sicherung
   zeigt zunächst auf den Speicher aus Schritt 1 (`backup.store.enabled: false`, `backup.store.external.endpoint`,
   sein Zugang in `nacho/nacho-backup-store`), und der Cluster der Datenbank entsteht daraus wie oben ab Schritt 3,
   ohne `targetTime`: CloudNativePG spielt alles WAL ein, das die Kopie hat. Es fehlt höchstens die letzte Stunde.
3. Die Dateien wie oben aus `nacho-files` in den neuen Speicher der Dateien holen.

Geprobt ist lokal: die Wiederherstellung in eine Kopie jede Woche (`nacho-restore-check`, `task test:restore`) und
einmal von Hand der Cluster, den der Chart mit `postgres.recovery` anlegt, als Kopie neben dem laufenden. Er trug den
Stand bis zum Zeitpunkt und nicht danach, die drei Logins meldeten sich mit den Passwörtern aus ihren Secrets an,
der Realm von Keycloak war da, und WAL und Vollsicherung gingen in den neuen Ordner. Nicht geprobt sind das Entfernen
und Neuanlegen von `nacho-postgres` selbst und der Weg aus der Kopie außerhalb.
