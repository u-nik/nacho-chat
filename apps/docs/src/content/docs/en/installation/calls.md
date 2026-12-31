---
title: Set up calls
description: Switch on audio and video calls on a Kubernetes installation, with the media server of the chart or one of your own.
---

[Calls](../messages/calls.md) go through a media server, LiveKit, which the Helm chart brings along. They are off by default, because they need two more host names and two open ports. The installation with Docker Compose has no calls.

## Switch on calls

1. Point two more host names to the ingress controller, here `calls.chat.example.com` and `turn.chat.example.com`.

2. Open UDP port 7882 and TCP port 7881 in the firewall, from the internet to the cluster.

3. Create the certificate for the second name. The one for the first name comes with the annotation of the ingress. Save this as `turn.yaml` and run `kubectl apply -f turn.yaml`:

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

4. Add the lines marked as new to `values.yaml`, each in its section, leave the others there as they are, and run [`helm upgrade`](./kubernetes.md#decide-who-may-register):

   ```yaml
   hosts:
     app: chat.example.com
     files: files.chat.example.com
     calls: calls.chat.example.com   # new
     turn: turn.chat.example.com     # new
   ingress:
     tlsSecrets:
       app: nacho-app-tls
       files: nacho-files-tls
       calls: nacho-calls-tls        # new
   calls:                            # new
     enabled: true                   # new
     turn:                           # new
       tlsSecret: nacho-turn-tls     # new
   ```

5. Call somebody in a different network, and once more from a network that lets only web pages through. The first call uses the two ports, the second goes through port 443.

## The address of the media server

Browsers send sound and picture to one public address. Which one depends on the cluster:

| Your cluster | Setting |
| --- | --- |
| A single node whose own address is public, such as k3s on a server | None. The media server finds out the address itself. |
| A load balancer with an address of its own | Reserve a fixed address for the Service `nacho-livekit-media`. Set it in `calls.media.nodeIP`, `calls.media.useExternalIP: false`, and the annotations of your provider in `calls.media.service.annotations`. The load balancer has to pass UDP and TCP. |
| No way to open the two ports | Set `calls.media.service.type: ClusterIP` and `calls.media.useExternalIP: false`. All calls then go through port 443, with a little more delay. |

With another ingress controller than Traefik, set `calls.turn.route: none`. Route `turn.chat.example.com` on port 443 yourself: end TLS there and pass the stream on as TCP to port 5349 of the Service `nacho-livekit`.

## Limits

- `calls.maxParticipants` sets how many people take part in one call, 50 by default.
- One pod carries all calls. An update of it ends the calls that are running; people join again.
- The bandwidth counts more than the CPU. A call of 50 people with 10 cameras sent about 125 Mbit/s out of the media server and used less than half a CPU core. Two shared screens in a call of 50 people sent about 235 Mbit/s, 5 Mbit/s for each person, and used a fifth of a core. Somebody with a small window receives smaller pictures and needs less; a high-density display needs two to three times as much as an ordinary one.

## A media server of your own

A LiveKit in the same cluster can take the place of the one in the chart. Leave `calls.enabled` off and set:

```yaml
calls:
  external:
    publicURL: https://livekit.example.com      # where browsers reach it
    apiURL: http://livekit.media.svc:7880       # where Nacho reaches it
    namespaceSelector:
      matchLabels: { kubernetes.io/metadata.name: media }
```

- Create the Secret `nacho-calls` with the fields `apiKey` and `apiSecret`, a key pair that this LiveKit knows.
- Let LiveKit report to `http://nacho-api.nacho.svc:9090/calls/events`, signed with that key (`webhook.urls`, `webhook.api_key`).
- Let it create rooms by itself (`room.auto_create: true`), close them 20 seconds after the last person left (`room.departure_timeout: 20`), and limit them to `calls.maxParticipants` (`room.max_participants`).
- Use it for this installation alone: whoever has one of its keys can enter every call.

## Related pages

- [Calls](../messages/calls.md): how people use them.
- [Production on Kubernetes](./production.md)
