import { crc32 } from "node:zlib";
import type { Upload } from "./files.ts";

/** Somebody of a workspace, by a key that messages use. */
export interface WorkspacePerson {
  key: string;
  name: string;
  /** Slack leaves it out for people without one. */
  email?: string;
}

export interface WorkspaceMessage {
  /** The key of whoever wrote it. */
  by: string;
  /** When, as ISO 8601 in UTC. */
  at: string;
  /** In Slack's markup; `<@key>` mentions somebody. */
  text: string;
  /** The names of emoji with the keys of who reacted. */
  reactions?: Record<string, string[]>;
  /** The names and sizes of the files it was sent with. */
  files?: { name: string; size: number }[];
  replies?: Omit<WorkspaceMessage, "replies">[];
}

export interface WorkspaceChannel {
  name: string;
  topic?: string;
  archived?: boolean;
  messages: WorkspaceMessage[];
}

/** A ZIP file with these files, by their names in it; they are stored as they are, without compression. */
function zip(files: Map<string, string>): Buffer {
  const entries: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of files) {
    const name = Buffer.from(path, "utf8");
    const data = Buffer.from(content, "utf8");
    // What the header of an entry and its line in the directory have in common: version, flags (names in UTF-8), method,
    // time, date (January 1, 1980), checksum, both sizes, and the lengths of name and extra field.
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0);
    shared.writeUInt16LE(0x0800, 2);
    shared.writeUInt16LE(0x21, 8);
    shared.writeUInt32LE(crc32(data), 10);
    shared.writeUInt32LE(data.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(name.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(offset, 10);
    entries.push(Buffer.from("PK\x03\x04", "latin1"), shared, name, data);
    directory.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), shared, place, name);
    offset += 30 + name.length + data.length;
  }
  const lines = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(files.size, 8);
  end.writeUInt16LE(files.size, 10);
  end.writeUInt32LE(lines.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...entries, lines, end]);
}

const personId = (key: string) => `U0${key.toUpperCase()}`;

/** The export of a Slack workspace, laid out as Slack lays it out: people, channels, and a file per channel and day. */
export function workspaceExport(name: string, people: WorkspacePerson[], channels: WorkspaceChannel[]): Upload {
  const files = new Map<string, string>();
  files.set(
    "users.json",
    JSON.stringify(
      people.map((person) => ({
        id: personId(person.key),
        name: person.key,
        profile: { display_name: "", real_name: person.name, ...(person.email ? { email: person.email } : {}) },
      })),
    ),
  );
  files.set(
    "channels.json",
    JSON.stringify(
      channels.map((channel, index) => ({
        id: `C0CHANNEL${index}`,
        name: channel.name,
        created: 1_500_000_000 + index,
        is_archived: channel.archived ?? false,
        topic: { value: channel.topic ?? "" },
        purpose: { value: "" },
      })),
    ),
  );
  let count = 0;
  for (const channel of channels) {
    const days = new Map<string, unknown[]>();
    const add = (message: Omit<WorkspaceMessage, "replies">, thread: string | null, replies: number): string => {
      count += 1;
      const ts = `${Date.parse(message.at) / 1000}.${String(count).padStart(6, "0")}`;
      const day = message.at.slice(0, 10);
      const entry = {
        type: "message",
        user: personId(message.by),
        text: message.text.replace(/<@([a-z]+)>/g, (_mention, key: string) => `<@${personId(key)}>`),
        ts,
        ...(thread === null && replies === 0 ? {} : { thread_ts: thread ?? ts }),
        ...(replies === 0 ? {} : { reply_count: replies }),
        reactions: Object.entries(message.reactions ?? {}).map(([emoji, keys]) => ({
          name: emoji,
          users: keys.map(personId),
          count: keys.length,
        })),
        ...(message.files === undefined
          ? {}
          : { files: message.files.map((file, index) => ({ id: `F0${count}${index}`, ...file })) }),
      };
      days.set(day, [...(days.get(day) ?? []), entry]);
      return ts;
    };
    for (const message of channel.messages) {
      const replies = message.replies ?? [];
      const ts = add(message, null, replies.length);
      for (const reply of replies) {
        add(reply, ts, 0);
      }
    }
    for (const [day, entries] of days) {
      files.set(`${channel.name}/${day}.json`, JSON.stringify(entries));
    }
  }
  return { name, mimeType: "application/zip", buffer: zip(files) };
}
