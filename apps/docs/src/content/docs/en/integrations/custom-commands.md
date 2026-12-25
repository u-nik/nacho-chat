---
title: Custom commands
description: Slash commands of your own that call one of your systems and answer as a bot – setup, request, answer and how to check the signature.
---

With a command of your own, everybody can ask one of your systems from the composer: `/invoice 1042` shows an invoice, `/deploy website` starts a deployment. Nacho calls an address of yours, and its answer appears in the conversation.

You need a small program that is reachable over HTTP and answers the call. This page describes both sides.

## Create a command

You need the permission to [manage bots](./overview.md#who-may-set-them-up).

1. Open the menu of the space and choose **Integrations**.
2. Under **Commands**, choose **Create command**.
3. Enter the name without the slash, such as `invoice`: lower-case letters, digits, `-` and `_`, up to 32 characters.
4. Under **Arguments** and **Description**, enter what the composer is to show, such as `[number]` and “Show an invoice”.
5. Enter the **Address** Nacho is to call.
6. Under **Bot**, choose who answers: a new or an existing bot.
7. Choose **Create** and copy the secret right away. It is not shown again.

![The dialog for the command /invoice with arguments, description and address](../../../../assets/screenshots/en/integrations/command.webp)

The command appears at once in the list that opens after typing `/`. Everybody except guests can run it, in every conversation they may write in. The bot does not have to belong to it.

Name, arguments, description and address can be changed later, the bot and the secret cannot. If you lose the secret, remove the command and create it again.

### Mentions as IDs

Switch on **Mentions as IDs** if the arguments name people or channels. Your system then gets `<@member-ID>` and `<#conversation-ID>` instead of the names typed.

## What your system receives

A `POST` with JSON:

```json
{
  "requestId": "…",
  "spaceId": "…",
  "conversationId": "…",
  "threadRootId": null,
  "member": { "id": "…", "name": "Anna Berger" },
  "command": "invoice",
  "text": "1042",
  "responseUrl": "https://chat.example.com/hooks/commands/…",
  "responseUrlExpiresAt": "2026-12-14T09:00:00Z"
}
```

| Field | Meaning |
| --- | --- |
| `text` | What was typed after the name |
| `member` | Who ran the command, without an email address |
| `threadRootId` | The message whose thread it was typed in, otherwise `null` |
| `responseUrl` | Where later answers go |

Ignore fields you do not know; more may be added.

## What your system answers

Answer within 3 seconds with a status from 200 to 299:

```json
{ "responseType": "in_channel", "text": "Invoice **1042** was paid on 12 December." }
```

| `responseType` | Effect |
| --- | --- |
| `ephemeral` | Only the person who ran the command sees the text; it is not stored |
| `in_channel` | The bot writes the text into the conversation, or into the thread |
| `none` or an empty body | Nothing visible |

If the answer takes too long or is an error, the person sees at the composer that the command failed.

### Answer later

If the work takes longer than 3 seconds, answer with an empty body or a short `ephemeral` note and send the result to `responseUrl`:

```sh
curl --request POST "$RESPONSE_URL" \
  --header 'Content-Type: application/json' \
  --data '{"text": "The deployment of **website** is done."}'
```

The address works for 30 minutes and for 5 messages. They are always visible to everybody in the conversation.

## Check the signature

Anybody who knows the address of your system could call it. So check that a call comes from Nacho. Commands, [event subscriptions](./event-subscriptions.md) and [web requests of workflows](./workflow-reference.md#send-a-web-request) are all signed the same way.

| Header | Content |
| --- | --- |
| `X-Nacho-Timestamp` | Time of the call in seconds since 1970 |
| `X-Nacho-Signature` | `v1=` and the HMAC-SHA256 in hexadecimal |

The signature is computed with the secret over `v1:`, the timestamp, `:` and the body exactly as it arrived. Reject calls whose timestamp is more than five minutes off.

```python
import hashlib
import hmac
import time


def is_from_nacho(secret: str, timestamp: str, signature: str, body: bytes) -> bool:
    """Checks a call. `body` is the raw body, before any JSON parsing."""
    if not timestamp.isdigit() or abs(time.time() - int(timestamp)) > 300:
        return False
    signed = b"v1:" + timestamp.encode() + b":" + body
    expected = "v1=" + hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)
```

Use the secret as the text you copied, without decoding it.

## Which addresses work

- `http://` or `https://`, on the ports 80 and 443
- no user name or password in the address
- no redirects
- no systems in the internal network, unless the operators of your installation have allowed them

## When a command does not run

A command marked **Not running** names the reason: its bot was removed, a built-in command now has the same name, or the operators have switched outgoing calls off.

## Limits

A space has at most 100 commands of its own.
