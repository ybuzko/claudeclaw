# Telegram topic names

The web UI shows Telegram forum topics by name ("Telegram · ClaudeClaw Development")
instead of by number ("topic 2038"). Bots cannot list a group's forum topics, so the
daemon learns names from the messages it receives and keeps them in a small file:

```
<project>/.claude/claudeclaw/topic-names.json
```

## Format

```json
{
  "version": 1,
  "chats": {
    "-1001234567890": {
      "title": "My Group",
      "topics": {
        "2038": { "name": "ClaudeClaw Development", "source": "edited", "updatedAt": "2026-12-21T20:00:00.000Z" },
        "255": { "name": "Family Timeline", "source": "manual" },
        "20": "Home Lab"
      }
    }
  }
}
```

- `chats` is keyed by the Telegram chat id as a string (group ids are negative).
- `title` (optional) is the group's title. It names the group's general chat, which has no
  topic part in its session key (`tg:<chatId>`). The daemon replaces it with Telegram's own
  title whenever a message from that group arrives.
- `topics` is keyed by the topic id (`message_thread_id`) as a string. This is the number in
  a session key `tg:<chatId>:<topicId>` and in the `[thread:N]` prompt line.
- A topic value is either an object or, for hand editing, just the name as a string.
  - `name`: required, trimmed, at most 256 characters.
  - `source`: `"created"`, `"edited"`, `"reply"` or `"manual"`. Missing means `"manual"`.
  - `updatedAt`: optional ISO timestamp, set by the daemon.

A missing, empty or invalid file is treated as "no names known"; the UI then shows the
topic number. The daemon never overwrites a file it cannot parse, so fix a typo rather than
expect it to heal.

## How names are learned

| Source    | Comes from                                                        | Overwrites                         |
|-----------|-------------------------------------------------------------------|------------------------------------|
| `edited`  | a `forum_topic_edited` service message that carries a name        | anything                           |
| `created` | a `forum_topic_created` service message                           | nothing, or a `reply`/`created` name |
| `reply`   | `reply_to_message.forum_topic_created.name` on an ordinary message | nothing, or another `reply` name   |
| `manual`  | a person editing the file                                         | (only replaced by `edited`)        |

Telegram attaches the topic-creation message to ordinary messages sent in a topic, but it
carries the topic's *original* name. That is why a `reply` name never replaces a name from a
rename (`edited`), from the creation message, or one entered by hand.

Forum service messages (topic created, renamed, closed, reopened, General hidden/unhidden)
are only used for this bookkeeping. They never start a Claude run.

## Pre-filling by hand

Edit the file while the daemon is running or stopped; the daemon re-reads it before every
write and the web UI re-reads it when it changes. Entries written as plain strings or with
`"source": "manual"` stay until the topic is actually renamed in Telegram.
