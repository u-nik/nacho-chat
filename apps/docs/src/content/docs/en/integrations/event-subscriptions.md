---
title: Event subscriptions
description: Have Nacho tell your system about new messages, reactions and members – events, format, delivery, retries and states.
---

With an event subscription, Nacho calls an address of yours whenever something happens in the conversations of a bot. Your program does not have to ask or keep a connection open.

A typical use: a bot answers whenever somebody mentions it. The subscription brings the message, and the program answers through the [API](./bots.md).

If a keyword or a reaction should simply start something, a [workflow](./workflows.md) does it without programming.

## Add a subscription

You need the permission to [manage bots](./overview.md#who-may-set-them-up). Your system must already be reachable, because Nacho checks the address while you create the subscription.

1. Open the menu of the space and choose **Integrations**.
2. At the bot, choose **Add subscription** under **Event subscriptions**.
3. Enter the **Address** and choose the **Events**.
4. Choose **Add**. Nacho sends a challenge to the address, see [below](#answer-the-challenge).
5. Copy the secret right away. It is not shown again.
6. Choose **Send a test event** to see whether a call arrives.

![The dialog for a subscription with the address and the list of events](../../../../assets/screenshots/en/integrations/subscription.webp)

The bot hears only of the conversations it belongs to, and never of what it does itself.

## Events

| Event | `type` |
| --- | --- |
| **Message written** | `message.created` |
| **Message changed** | `message.changed` |
| **Message deleted** | `message.deleted` |
| **Reaction added** | `reaction.added` |
| **Reaction removed** | `reaction.removed` |
| **Bot added** to a conversation | `bot.added` |
| **Bot removed** from a conversation | `bot.removed` |
| **Member joined** a conversation of the bot | `member.joined` |
| **Member left** a conversation of the bot | `member.left` |
| **Bot mentioned** by name | `bot.mentioned` |

No event tells of messages that a space deletes because their [period](../space/retention.md) is over. A [self-deleting message](../messages/self-deleting.md) arrives without its text and without **Bot mentioned**: its `body` is empty and `selfDeleting` is set.

Besides those you chose, every subscription gets three kinds of calls: `challenge`, `resync` and `test`.

## What your system receives

A `POST` with JSON. Every field is always there; what does not apply to an event is `null`.

```json
{
  "type": "bot.mentioned",
  "deliveryId": "…",
  "subscriptionId": "…",
  "spaceId": "…",
  "botId": "…",
  "occurredAt": "2026-12-14T08:30:00Z",
  "conversationId": "…",
  "actorId": "…",
  "message": { "id": "…", "body": "<@…> which build is live?" },
  "revision": 7,
  "reaction": null,
  "member": null,
  "challenge": null,
  "gapStart": null,
  "gapEnd": null
}
```

`message` is shortened here. It has the same fields as in the [API](./bots.md#use-the-api).

| Header | Content |
| --- | --- |
| `X-Nacho-Event` | The `type` |
| `X-Nacho-Delivery-Id` | The `deliveryId` |
| `X-Nacho-Timestamp`, `X-Nacho-Signature` | The [signature](./custom-commands.md#check-the-signature) with the secret of the subscription |

Answer within 5 seconds with a status from 200 to 299. If the work takes longer, answer first and work afterwards.

## Answer the challenge

Before a subscription is created, switched on again or gets a new address, Nacho sends a call with the `type` `challenge`. Your system answers within 5 seconds with the same value:

```json
{ "challenge": "the value from the call" }
```

At the first challenge your system does not know the secret yet. Answer that one without checking the signature.

## Handle calls correctly

- Twice: a call can arrive more than once. Remember the `deliveryId` and drop a known one.
- Out of order: a call can overtake another. If you already hold a message with a higher `revision`, drop the older state.
- Gaps: after a `resync`, calls are missing between `gapStart` and `gapEnd`. Load what you need through the API.
- Unknown fields: ignore them; more may be added.

## Retries and states

If a call does not arrive, Nacho tries again: after 15 seconds, then with growing pauses of up to an hour, for 24 hours.

| State | Meaning |
| --- | --- |
| **Active** | Calls go out |
| **Paused** | More than 1,000 calls were waiting. Nothing new is added for a minute, then a `resync` follows. |
| **Switched off** | No call arrived for 24 hours. The bot tells the owners and whoever created the subscription in a direct message. Repair the system and choose **Switch on again**. |
| **Off** | The operators of the installation have switched outgoing calls off |

**Last calls** shows the last 100 calls of 7 days with status, duration and number of attempts, without their content. Look there first if something does not arrive.

## Change or remove

- **Edit** changes address and events. A new address has to answer the challenge.
- **New secret** replaces the secret at once, also for calls that are waiting.
- **Remove** ends the subscription. Calls that are waiting no longer go out.

## Limits

A bot has at most 5 subscriptions. All subscriptions of a space together make at most 600 calls a minute; what goes beyond arrives later. If an address does not answer in time five times in a row, Nacho leaves it alone for 30 seconds, then longer each time, up to ten minutes. For the address, the [same rules](./custom-commands.md#which-addresses-work) apply as for commands.
