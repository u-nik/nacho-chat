---
title: Webhooks
description: Have a build server, a monitor or a script post into a channel with a single HTTP call – setup, format, errors and example.
---

A webhook is an address for one channel. Whoever sends text to it writes into that channel as a bot. That is the simplest way to bring messages of other systems into Nacho.

![A message of the bot Build server in a channel, posted through a webhook](../../../../assets/screenshots/en/integrations/webhook.webp)

## Create a webhook

You need the permission to [manage bots](./overview.md#who-may-set-them-up) and to add people to the channel. Where [only certain people may post](../channels/manage.md#let-only-certain-people-post), you have to be one of them; the webhook then posts there without its bot being named.

1. Open the menu of the channel and choose **Webhooks**.
2. Choose **Create webhook**.
3. Under **Posts as**, choose **New bot** and give it a name, or choose an existing bot.
4. Switch on **May use @channel and @here** only if its messages have to address everybody. You need the right to use both yourself.
5. Choose **Create webhook** and copy the address right away. It is not shown again.

![The dialog for a new webhook with the choice of the bot and its name](../../../../assets/screenshots/en/integrations/webhook-create.webp)

:::caution
Whoever knows the address can write into the channel. Store it like a password: in the secret store of the other system, not in source code.
:::

## Post a message

Send a `POST` with JSON to the address:

```sh
curl --request POST "$NACHO_WEBHOOK_URL" \
  --header 'Content-Type: application/json' \
  --data '{
    "text": "Build 128 of **website** has passed. [Report](https://ci.example.com/128)",
    "username": "Production",
    "iconEmoji": "🚀"
  }'
```

| Field | Required | Meaning |
| --- | --- | --- |
| `text` | yes | The message, 1 to 10,000 characters, with the [formatting](../messages/write.md) of messages in Markdown |
| `username` | no | A name shown next to that of the bot, up to 80 characters |
| `iconEmoji` | no | One emoji shown next to it |

The answer is `200` with the message:

```json
{
  "id": "…",
  "permalink": "https://chat.example.com/…"
}
```

### Mention somebody

Names such as `@Anna` stay plain text. Use IDs:

| Write | Mentions |
| --- | --- |
| `<@member-ID>` | a member |
| `<@&group-ID>` | a group |
| `<#conversation-ID>` | a channel, as a link |
| `<@channel>`, `<@here>` | everybody in the channel or everybody online, if the webhook may |

The IDs come from the [API](./bots.md#use-the-api).

### Avoid duplicates

If your system repeats a call after a network error, send the header `Idempotency-Key` with a value of your own, such as the number of the build. The same key returns the message of the first call instead of posting again.

## Errors

| Answer | Meaning |
| --- | --- |
| `400 invalid_request` | `text` is missing or too long, or the body is no JSON; `fields` names the place |
| `403 forbidden` | The text addresses `<@channel>`, `<@here>` or a large group, and the webhook may not |
| `404 not_found` | The address is wrong, replaced or revoked, or the bot is no longer in the channel |
| `409 conversation_archived` | The channel is archived |
| `429 rate_limited` | Too fast: 10 calls at once, then one per second. Wait the seconds in `Retry-After`. |

## Replace or revoke

In the list of webhooks of the channel:

- **New address** replaces the address. The old one stops working at once; bot and settings stay.
- **Revoke** ends the webhook for good. The bot and its messages stay.

A webhook marked **Inactive** posts nothing: its bot was taken out of the channel or removed from the space, or the channel is archived. Add the bot again or reopen the channel, and it works again. If the bot was removed from the space, create a new webhook.

## Limits

A channel has at most 10 webhooks. A call may be up to 64 KiB large. Files cannot be sent through a webhook; use a [bot](./bots.md) for that.

## Related

- [Workflow from a webhook](./workflow-reference.md#start-from-another-system): if more than one message should follow from the call
- [Bots and the API](./bots.md): if the system should also read or change messages
