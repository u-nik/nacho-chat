---
title: Anrufe einrichten
description: Audio- und Videoanrufe auf einer Kubernetes-Installation einschalten, mit dem Medienserver des Charts oder einem eigenen.
---

[Anrufe](../messages/calls.md) laufen über einen Medienserver, LiveKit, den der Helm-Chart mitbringt. Sie sind standardmäßig aus, weil sie zwei weitere Hostnamen und zwei offene Ports brauchen. Die Installation mit Docker Compose hat keine Anrufe.

## Anrufe einschalten

1. Lass zwei weitere Hostnamen auf den Ingress-Controller zeigen, hier `calls.chat.example.com` und `turn.chat.example.com`.

2. Öffne in der Firewall den UDP-Port 7882 und den TCP-Port 7881 vom Internet zum Cluster.

3. Lege das Zertifikat für den zweiten Namen an. Das für den ersten kommt über die Annotation des Ingress. Speichere das als `turn.yaml` und führe `kubectl apply -f turn.yaml` aus:

   ```yaml
   apiVersion: cert-manager.io/v1
   kind: Certificate
   metadata:
     name: nacho-turn-tls
     namespace: nacho
   spec:
     secretName: nacho-turn-tls
     dnsNames: [turn.chat.example.com]
     issuerRef:
       kind: ClusterIssuer
       name: letsencrypt
   ```

4. Ergänze in `values.yaml` die als neu markierten Zeilen, jede in ihrem Abschnitt, lass die anderen dort, wie sie sind, und führe [`helm upgrade`](./kubernetes.md#festlegen-wer-sich-registrieren-darf) aus:

   ```yaml
   hosts:
     app: chat.example.com
     files: files.chat.example.com
     calls: calls.chat.example.com   # neu
     turn: turn.chat.example.com     # neu
   ingress:
     tlsSecrets:
       app: nacho-app-tls
       files: nacho-files-tls
       calls: nacho-calls-tls        # neu
   calls:                            # neu
     enabled: true                   # neu
     turn:                           # neu
       tlsSecret: nacho-turn-tls     # neu
   ```

5. Ruf jemanden in einem anderen Netz an und noch einmal aus einem Netz, das nur Webseiten durchlässt. Der erste Anruf benutzt die beiden Ports, der zweite läuft über Port 443.

## Die Adresse des Medienservers

Browser schicken Ton und Bild an eine öffentliche Adresse. Welche das ist, hängt vom Cluster ab:

| Dein Cluster | Einstellung |
| --- | --- |
| Ein einzelner Node mit eigener öffentlicher Adresse, zum Beispiel k3s auf einem Server | Keine. Der Medienserver findet die Adresse selbst heraus. |
| Ein Load-Balancer mit eigener Adresse | Reserviere eine feste Adresse für den Service `nacho-livekit-media`. Trage sie in `calls.media.nodeIP` ein, setze `calls.media.useExternalIP: false` und die Annotationen deines Anbieters in `calls.media.service.annotations`. Der Load-Balancer muss UDP und TCP durchlassen. |
| Keine Möglichkeit, die zwei Ports zu öffnen | Setze `calls.media.service.type: ClusterIP` und `calls.media.useExternalIP: false`. Alle Anrufe laufen dann über Port 443, mit etwas mehr Verzögerung. |

Mit einem anderen Ingress-Controller als Traefik setze `calls.turn.route: none`. Leite `turn.chat.example.com` auf Port 443 selbst weiter: Beende TLS dort und gib den Datenstrom als TCP an Port 5349 des Service `nacho-livekit`.

## Grenzen

- `calls.maxParticipants` legt fest, wie viele Personen an einem Anruf teilnehmen, standardmäßig 50.
- Ein Pod trägt alle Anrufe. Wird er aktualisiert, enden die laufenden Anrufe; die Leute treten wieder bei.
- Die Bandbreite zählt mehr als die CPU. Ein Anruf mit 50 Personen und 10 Kameras schickte etwa 125 Mbit/s aus dem Medienserver und brauchte weniger als einen halben CPU-Kern. Zwei geteilte Bildschirme in einem Anruf mit 50 Personen schickten etwa 235 Mbit/s, also 5 Mbit/s je Person, und brauchten ein Fünftel eines Kerns. Wer ein kleines Fenster hat, bekommt kleinere Bilder und braucht weniger; ein hochauflösendes Display braucht zwei- bis dreimal so viel wie ein gewöhnliches.

## Ein eigener Medienserver

Ein LiveKit im selben Cluster kann den des Charts ersetzen. Lass `calls.enabled` aus und setze:

```yaml
calls:
  external:
    publicURL: https://livekit.example.com      # wo Browser es erreichen
    apiURL: http://livekit.media.svc:7880       # wo Nacho es erreicht
    namespaceSelector:
      matchLabels: { kubernetes.io/metadata.name: media }
```

- Lege das Secret `nacho-calls` mit den Feldern `apiKey` und `apiSecret` an, einem Schlüsselpaar, das dieses LiveKit kennt.
- Lass LiveKit an `http://nacho-api.nacho.svc:9090/calls/events` melden, mit diesem Schlüssel signiert (`webhook.urls`, `webhook.api_key`).
- Lass es Räume selbst anlegen (`room.auto_create: true`), sie 20 Sekunden nach dem letzten Teilnehmer schließen (`room.departure_timeout: 20`) und auf `calls.maxParticipants` begrenzen (`room.max_participants`).
- Benutze es nur für diese Installation: Wer einen seiner Schlüssel hat, kommt in jeden Anruf.

## Verwandte Seiten

- [Anrufe](../messages/calls.md): wie man sie benutzt.
- [Produktion auf Kubernetes](./production.md)
