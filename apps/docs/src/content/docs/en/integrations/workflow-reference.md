---
title: Workflow reference
description: All triggers, steps, conditions, variables, run states and limits of workflows, for looking up.
---

How to build a workflow is in [Build a workflow](./workflows.md). This page lists what there is.

## Triggers

The trigger is set under **Starts**. It can be changed only while the workflow is a draft.

| Trigger | Starts when | Good to know |
| --- | --- | --- |
| **By hand** | somebody chooses it from the lightning button of the composer | Not in threads and direct messages |
| **A message with a keyword** | a person writes a message with one of up to 10 keywords | Case does not matter; a keyword also counts inside a word. Edits start nothing. A reply counts only with **Replies in threads count too**, or if it was also sent to the channel. |
| **A reaction** | a person reacts with the chosen emoji | Every skin tone counts, once per person and message |
| **Somebody joins** | a person joins the channel, in whatever way | In the main channel it greets everybody who is new in the space |
| **From a webhook** | another system calls the address of the workflow | See [Start from another system](#start-from-another-system) |
| **On a schedule** | the chosen time comes, in every channel it is switched on in | Once, daily, weekly or monthly |

Messages and reactions of bots never start a workflow, so workflows cannot trigger each other in a loop.

### Schedules

- The time counts in the time zone set under **About**.
- For **Every month**, days 29 to 31 run on the last day of shorter months. **Last day** always does.
- A time missed because the server was down runs once when it is back.

## Steps

Steps run one after another. A workflow has 1 to 50 of them. Change their order with **Move up**, **Move down** and **Move to …** in the menu of a step.

| Step | What it does | Limits |
| --- | --- | --- |
| **Send a message** | Writes as the bot | 10,000 characters |
| **Send a message with buttons** | Asks and waits for the first choice | 1 to 5 buttons; open for 1 hour to 30 days, 7 days unless set |
| **Collect answers in a form** | Collects answers, at the start or through a message with a button | 1 to 20 fields |
| **Wait** | Pauses the run | 1 minute to 30 days |
| **Continue only if** | Ends the run here if a condition does not hold | 1 to 5 conditions, all must hold |
| **Branch** | Takes one of several ways, or **Otherwise** | 2 to 5 branches; a branch may hold one more level |
| **React to the message** | Adds an emoji to the message that started the run | Only for the triggers with a message |
| **Add to a channel** | Adds a member to a channel | No guests |
| **Send a web request** | Calls another system and can use its answer | At most 5 per workflow |

### Where a message goes

Under **Send to** you choose:

- **The channel the run starts in**
- **In the thread of the message**, for the triggers with a message
- **Another channel**; the bot joins it when you publish
- **A member, as a direct message**
- a variable that holds a member or a channel, such as whoever started the run

### Who may answer

For buttons, **Who may choose** offers **Everybody in the conversation**, **Whoever started the run** or **Certain members** (at most 20). Forms have the same choice under **Who may fill it in**. In a direct message, it is always the person it goes to.

When the time under **Open for** is over, buttons and forms take nothing more, and the run ends as **Expired**.

### Field types of a form

| Type | Answer |
| --- | --- |
| **Text** | One line, up to 200 characters |
| **Long text** | Several lines, up to 3,000 characters |
| **Choice** | One of 2 to 50 options |
| **Checkbox** | `yes` or `no` |
| **Date** | A day, such as `2026-12-24` |
| **Member** | A member of the space |
| **Channel** | A channel the person sees |

### Conditions

**Continue only if** and **Branch** compare a variable with a value you enter.

| Variable holds | Comparisons |
| --- | --- |
| a text | **equals**, **does not equal**, **contains**, **does not contain**, **starts with**, **ends with**, **is empty**, **is not empty** |
| a member or a channel | **is**, **is not** |

Texts are compared without regard to case. In a branch step, the first branch whose conditions all hold runs. Afterwards the run goes on with the step after it.

## Variables

Put a variable into a text with **Insert variable**, or type it: `{{trigger.member}}`. To write two braces as text, type `\{{`.

### From the trigger

| Variable | Holds | Available for |
| --- | --- | --- |
| `{{workflow.name}}` | Name of the workflow | all |
| `{{trigger.channel}}` | Channel of the run | all |
| `{{trigger.time}}` | Start of the run, on a schedule the planned time | all |
| `{{trigger.member}}` | Whoever started it: clicked, wrote, reacted or joined | by hand, message, reaction, joining |
| `{{trigger.message.text}}` | Text of the message | message, reaction |
| `{{trigger.message.link}}` | Link to the message | message, reaction |
| `{{trigger.message.author}}` | Whoever wrote the message | reaction |
| `{{trigger.emoji}}` | The emoji | reaction |
| `{{trigger.data.<key>}}` | A variable of the call | webhook |

### From earlier steps

A step that provides something has a **Key**. It names the variables for the steps after it. With the key `request`:

| Variable | Holds | From |
| --- | --- | --- |
| `{{steps.request.button}}` | Label of the chosen button | message with buttons |
| `{{steps.request.member}}` | Whoever chose or filled in the form | message with buttons, form |
| `{{steps.request.<field>}}` | The answer to the field with that key | form |
| `{{steps.request.<output>}}` | An output of the answer | web request |

What a step inside a branch provides is not available after the branch.

### How variables are written

- A member is mentioned and gets a notification.
- A channel becomes a link to it.
- A time is written in the time zone of the workflow.
- A text mentions nobody, even if it contains `@channel` or a name.

For `@channel` and `@here` in the text of a step itself, switch on **May address everybody**.

## Start from another system

With the trigger **From a webhook**, every channel you switch the workflow on in gets its own address. It is shown once.

1. Under **Variables**, name what the call hands over: a key, a type and whether it is **Required**. At most 20.
2. Publish the workflow and switch it on in a channel.
3. Copy the address and store it in the other system.

```sh
curl --request POST "$NACHO_WORKFLOW_URL" \
  --header 'Content-Type: application/json' \
  --data '{"title": "Build 128 failed", "owner": "anna@example.com"}'
```

The body is a JSON object whose values are texts. Members and channels go in by their ID, the type **Member (by email address)** by an address. The answer is `202` with the ID of the run.

| Answer | Meaning |
| --- | --- |
| `202` | The run started |
| `400 invalid_request` | A required variable is missing or a value has the wrong form; `fields` names it |
| `404 not_found` | Wrong or replaced address, or the workflow does not run in this channel |
| `409 conversation_archived` | The channel is archived |
| `429 rate_limited` | Too many calls; wait the seconds in `Retry-After` |
| `503 temporarily_unavailable` | Nacho cannot start it at the moment, for example during an update; try again after the seconds in `Retry-After` |

With the header `Idempotency-Key`, a repeated call returns the run of the first one and starts no second.

If the address gets into the wrong hands, choose **New address** next to the channel. The old one stops working at once.

## Send a web request

The step sends a signed `POST` with JSON to an address of yours:

```json
{
  "workflow": { "id": "…", "name": "Request leave" },
  "run": { "id": "…", "startedAt": "2026-12-14T08:30:00Z" },
  "step": { "id": "…" },
  "space": { "id": "…" },
  "conversation": { "id": "…" },
  "data": { "from": "2026-12-21", "to": "2026-12-23" }
}
```

- **Data** holds up to 20 fields of your own, each with a key and a text with variables.
- **Outputs** names up to 10 keys that Nacho reads from a JSON answer. They become variables of the steps after it.
- The address has 5 seconds to answer with a status from 200 to 299. After a timeout, a broken connection, `429` or a status from 500 on, Nacho tries again three times within about a minute. Any other answer fails the run.
- A space sends up to 60 web requests per minute; more have to wait.
- Because of the retries, the same call can arrive more than once. Recognize it by `run.id` and `step.id`.

Every call is signed with the secret of the workflow. It is shown when you save the first web request; **New secret** replaces it. How to check the signature: [Check the signature](./custom-commands.md#check-the-signature).

## States of a run

| State | Meaning |
| --- | --- |
| **Queued** | Is about to start |
| **Running** | Works through its steps |
| **Waiting** | Waits for an answer or until a time |
| **Succeeded** | All steps are done |
| **Stopped** | A condition did not hold |
| **Expired** | Nobody answered in time |
| **Cancelled** | Somebody cancelled it, or the message it waited for was deleted |
| **Failed** | A step could not run; the run names the reason |

## When a workflow does not run

The list and the editor show **Not running** with the reason:

- It is still a draft.
- Nacho switched it off after 20 failed runs in a row. Publish it again.
- Its bot was removed from the space. The workflow cannot be used any more; create it anew.
- Its bot is no longer in the channel. Add it again.
- The channel is archived.
- It sends web requests, and the operators have switched outgoing calls off.
- It needs a newer version of Nacho. It stays as it is until the server is updated.

## Limits

| What | At most |
| --- | --- |
| Workflows per space | 50 |
| Steps per workflow | 50 |
| Channels per workflow | 25 |
| Workflows per channel | 20 |
| Exported file | 256 KB |
| History of runs | 30 days after the end |
