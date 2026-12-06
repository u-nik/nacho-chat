# Nacho

Not another chat, obviously: eine mandantenfähige Chat-Plattform. Was gebaut wird und wie, steht in
[docs/spezifikation.md](docs/spezifikation.md); die Arbeitsregeln stehen in [AGENTS.md](AGENTS.md).

Stand: Meilenstein M2. Registrierung und Anmeldung, Spaces mit Mitgliedern, Rollen und Einladungen, Channels,
Direktnachrichten und Nachrichten in Echtzeit mit Lesestand funktionieren lokal von Anfang bis Ende; Threads,
Reactions und Mentions folgen mit M3.

## Aufbau

| Pfad | Inhalt |
|---|---|
| `apps/server/` | Go: ein Programm mit den Rollen `api`, `realtime`, `worker` und dem Befehl `migrate` |
| `apps/web/` | Web-Client (React, Vite); wird von `api` ausgeliefert |
| `apps/keycloak/` | Keycloak-Image mit dem Theme der Login-Seiten und E-Mails und dem Captcha der Registrierung |
| `.infra/` | Helm-Chart für lokal und Produktion |
| `dev/` | Nur für lokal: kind, Traefik, Values, Skripte |
| `tests/e2e/` | Browser-Tests gegen den laufenden Stack |
| `docs/` | Spezifikation; [Betrieb](docs/betrieb.md) einer Umgebung mit einem Beispiel ihrer Values |

## Lokal starten

Voraussetzungen: Docker, [kind](https://kind.sigs.k8s.io), kubectl, [Helm](https://helm.sh) 4,
[Task](https://taskfile.dev), [mkcert](https://github.com/FiloSottile/mkcert), Go 1.27, Node 22 (ab 22.18) und
python3 (für `task test:network`).

```sh
mkcert -install   # einmal: die lokale Zertifizierungsstelle im System eintragen
task up           # Cluster anlegen, alles bauen und ausrollen
```

Danach:

| Adresse | Was |
|---|---|
| https://app.nacho.localhost:8443 | Nacho |
| https://mail.nacho.localhost:8443 | Postfach für alle E-Mails des Clusters (Mailpit) |
| https://files.nacho.localhost:8443 | Objektspeicher; Browser laden dort Dateien hoch und herunter, nur mit einer signierten Adresse |
| https://auth.nacho.localhost:8443/admin/ | Admin-Konsole von Keycloak; Login in `dev/values.local.yaml` unter `devSecrets.keycloakAdmin` |

Registrieren: Adresse angeben, den Link aus der E-Mail im Postfach öffnen, Passwort festlegen. Auch Einladungen
landen im Postfach.

Google und Microsoft als Anmeldung sind lokal abgeschaltet; sie brauchen bei beiden Anbietern eine registrierte
Anwendung (`keycloak.identityProviders` in `.infra/values.yaml`).

`*.localhost` löst jeder Browser auf den eigenen Rechner auf; es braucht keinen Eintrag in `/etc/hosts`. Der Port
ist 8443, weil 443 auf Entwicklungsrechnern oft belegt ist.

| Befehl | Wirkung |
|---|---|
| `task deploy` | Nach Änderungen an Server, Web-Client, Theme oder Chart: bauen und ausrollen. Unverändertes bleibt stehen |
| `task web` | Vite-Server mit Hot Reload unter https://app.nacho.localhost:5173; API, Anmeldung und WebSocket gehen an den Cluster |
| `task status`, `task logs -- api` | Pods zeigen, Logs einer Rolle verfolgen |
| `task down` | Cluster samt Daten löschen |

Alle Aufgaben arbeiten mit einem eigenen Kubeconfig unter `dev/.local/` und fassen keinen anderen Cluster an, auch
wenn in der Shell ein anderes `KUBECONFIG` gesetzt ist. Wer selbst in den Cluster schauen will:
`kubectl --kubeconfig dev/.local/kubeconfig get pods -n nacho`.

Unter `task web` führt die Anmeldung über den Cluster; danach steht der Browser auf Port 8443. Die Session gilt
auch auf Port 5173, die Adresse dort einfach erneut öffnen. Dateien lädt der Browser auch von dort direkt in den
Objektspeicher des Clusters; die Origin des Vite-Servers steht dafür in `dev/values.local.yaml`
(`objectStore.extraUploadOrigins`).

## Prüfen

| Befehl | Wirkung |
|---|---|
| `task check` | Formatierung, Linting, Typen, Unit-Tests, erzeugter Code, Chart, Alarmregeln mit `promtool` aus einem Container; ohne Cluster |
| `task test:integration` | Server gegen echtes PostgreSQL, NATS, einen Objektspeicher und clamd in Wegwerf-Containern |
| `task test:e2e` | Browser-Tests gegen den Cluster aus `task up` |
| `task test:network` | NetworkPolicies im Cluster aus `task up`: kurzlebige Pods je Rolle erreichen, was sie sollen, und sonst nichts |
| `task test:restore` | Sicherung und Wiederherstellung im Cluster aus `task up` mit den Jobs des Charts (Spezifikation 7.4) |
| `task test:load` | Lasttest gegen den Cluster aus `task up`, etwa `task test:load -- -members 2000`; braucht Docker Desktop, das Container den Rechner als `host.docker.internal` erreichen lässt; nicht Teil der Prüfungen vor einem PR (Spezifikation 4.1) |
| `task test:object-store-failover` | Ausfalltest für RustFS als Verbund aus vier Knoten in Wegwerf-Containern, ohne Cluster; nicht Teil der Prüfungen vor einem PR (Spezifikation 10, Frage 2) |
| `task server:generate` | Go-Code aus `openapi.yaml` und den SQL-Abfragen neu erzeugen |

Vor jedem Pull Request laufen `task check`, `task test:integration`, `task test:e2e` und der Review-Skill
`nacho-review` (AGENTS.md), nach Änderungen an NetworkPolicies oder Sicherung auch `task test:network` und
`task test:restore`. CI führt alle diese Aufgaben aus.
