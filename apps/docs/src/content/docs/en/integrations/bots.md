---
title: Bots and the API
description: Create a bot, give it a token and use the API of Nacho with it – read and send messages, react, manage channels.
---

A bot is a member without an account that a program acts as. With a token, the program can do through the API what people do in the client: read, write, react, upload files, manage channels.

If your program only has to post into one channel, a [webhook](./webhooks.md) is simpler.

## Create a bot

You need the permission to [manage bots](./overview.md#who-may-set-them-up).

1. Open the menu of the space and choose **Integrations**.
2. Choose **Create bot**, enter a name and a description and choose **Create**.
3. Add the bot to the channels it is to work in: menu of the channel → **Members** → **Add**.

A bot has the role Member and sees only the conversations it belongs to, its direct messages included. Whoever manages bots can create a token for each of them and so read what it reads. For channels it does not belong to, the API answers `404`, even for public ones. Where [only certain people may post](../channels/manage.md#let-only-certain-people-post), name the bot there; otherwise it gets `403 posting_restricted`.

## Create a token

1. Choose **Create token** at the bot.
2. Give the token a name that says what it is for.
3. Choose the permissions. Take only what the program needs.
4. Under **Valid for**, choose 30 days, 90 days, 365 days or **No expiry**.
5. Choose **Create token** and copy it right away. It is not shown again.

![The dialog for a new token with name and permissions](../../../../assets/screenshots/en/integrations/bot-token.webp)

| Permission | Allows |
| --- | --- |
| `spaces:read` | Read name, icon, settings and emoji of the space |
| `members:read` | Read the member list, the status of members and the groups |
| `conversations:read` | See the conversations it belongs to, who is in them and their [links](../messages/links.md) |
| `conversations:write` | Create and change channels and the links of conversations, add members and groups, leave, open direct messages |
| `messages:read` | Read and search messages, threads and pins, receive events in real time |
| `messages:write` | Write, edit and delete messages, show typing |
| `reactions:write` | React |
| `pins:write` | Pin and unpin messages |
| `files:read` | Download files and list those of a conversation |
| `files:write` | Upload and delete files |

At the token you see when it was last used. If you no longer need it or it got into the wrong hands, choose **Revoke**; whoever uses it is turned away at once.

## Use the API

The address of every call starts with that of your Nacho and the ID of the space, which **Integrations** shows under **Space ID**:

```text
https://chat.example.com/api/v1/spaces/<Space ID>/…
```

The examples expect these values in the environment:

```sh
export NACHO_API="https://chat.example.com/api/v1/spaces/<Space ID>"
export NACHO_TOKEN="…"   # from your secret store
```

### Find conversations

Needs `conversations:read`. The answer lists the conversations of the bot with their IDs.

```sh
curl "$NACHO_API/conversations" \
  --header "Authorization: Bearer $NACHO_TOKEN"
```

### Send a message

Needs `messages:write`.

```sh
curl --request POST "$NACHO_API/conversations/<conversation ID>/messages" \
  --header "Authorization: Bearer $NACHO_TOKEN" \
  --header 'Content-Type: application/json' \
  --data "{\"clientId\": \"$(uuidgen)\", \"body\": \"Good morning, <@member-ID>!\"}"
```

`clientId` is a UUID you choose for each message. If you repeat a call with the same one, for example after a network error, the message is not sent twice.

### Mark a message and ask for acknowledgement

Add `priority` with `important` or `urgent`, `acknowledgementRequested`, or both when you send a message. Replies take neither.

```sh
curl --request POST "$NACHO_API/conversations/<conversation ID>/messages" \
  --header "Authorization: Bearer $NACHO_TOKEN" \
  --header 'Content-Type: application/json' \
  --data "{\"clientId\": \"$(uuidgen)\", \"body\": \"Maintenance tonight at 10 pm\", \"priority\": \"urgent\", \"acknowledgementRequested\": true}"
```

Who has [acknowledged](../messages/priority.md) the message, and with `state=missing` who has not, a token with `messages:read` finds out like this:

```sh
curl "$NACHO_API/conversations/<conversation ID>/messages/<message ID>/acknowledgements?state=missing" \
  --header "Authorization: Bearer $NACHO_TOKEN"
```

A bot itself is never asked and acknowledges nothing.

### Read messages

Needs `messages:read`. Without `before` and `after` you get the newest ones, oldest first.

```sh
curl "$NACHO_API/conversations/<conversation ID>/messages?limit=20" \
  --header "Authorization: Bearer $NACHO_TOKEN"
```

### Reply and react

| Task | Call | Permission |
| --- | --- | --- |
| Reply in a thread | `POST /conversations/{id}/messages/{messageId}/replies` | `messages:write` |
| Send that reply to the channel as well | the same, with `"alsoInConversation": true` | `messages:write` |
| Edit a message of the bot | `PATCH /conversations/{id}/messages/{messageId}` | `messages:write` |
| React | `PUT /conversations/{id}/messages/{messageId}/reactions/{emoji}` | `reactions:write` |
| Open a direct message | `POST /direct-conversations` | `conversations:write` |
| List the members | `GET /members` | `members:read` |

All calls, fields and answers are in the [OpenAPI description](https://github.com/u-nik/nacho-chat/blob/main/apps/server/openapi/openapi.yaml). You can load it into an API client or generate code from it.

### Good to know

- Lists come in pages: `nextCursor` of the answer is the value of `cursor` for the next page.
- Errors are JSON with `code`, `error` and `requestId`. Decide by `code`, such as `insufficient_scope` if a permission is missing.
- Calls that come too fast get `429` with the header `Retry-After`, which names the seconds to wait.
- A body may be up to 64 KiB large. Files are uploaded separately.

## Learn about new messages

There are two ways, and neither needs constant asking:

- An [event subscription](./event-subscriptions.md): Nacho calls an address of yours. The simplest way if your program can be reached from Nacho.
- The WebSocket connection at `/ws` with the token in the header `Authorization`: for programs without an address of their own. Needs `messages:read`.

## Change or remove a bot

**Edit** changes name, description and picture. **Remove** takes the bot out of the space: its tokens stop working and it leaves all channels. A private channel to which only the bot still belongs is deleted. What it wrote stays.

## Limits

A space has at most 50 bots, a bot at most 10 valid tokens.
