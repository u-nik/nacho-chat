// Mentions und Verweise auf Channels stehen im Text einer Nachricht als Kennungen (Spezifikation 3.9): `<@Mitglied>`, `<@channel>`, `<@here>`, `<#Konversation>`. Angezeigt und getippt werden Namen; diese Datei übersetzt in beide Richtungen.

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TOKEN = new RegExp(`<@(${ID}|channel|here)>|<#(${ID})>`, "g");
const WORD = /[\p{L}\p{N}_]/u;

export type MentionPart =
  | { kind: "text"; text: string }
  | { kind: "member"; id: string }
  // Alle Mitglieder der Konversation (`channel`) oder die, die gerade da sind (`here`).
  | { kind: "all"; scope: "channel" | "here" }
  | { kind: "conversation"; id: string };

// Zerlegt einen Text in das, was Text bleibt, und die Kennungen darin.
export function splitMentions(text: string): MentionPart[] {
  const parts: MentionPart[] = [];
  let end = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > end) {
      parts.push({ kind: "text", text: text.slice(end, match.index) });
    }
    const [token, member, conversation] = match;
    if (conversation !== undefined) {
      parts.push({ kind: "conversation", id: conversation });
    } else if (member === "channel" || member === "here") {
      parts.push({ kind: "all", scope: member });
    } else if (member !== undefined) {
      parts.push({ kind: "member", id: member });
    }
    end = match.index + token.length;
  }
  if (end < text.length) {
    parts.push({ kind: "text", text: text.slice(end) });
  }
  return parts;
}

// Was die Person im Eingabefeld aus einer Auswahlliste eingesetzt hat: Hinter dem Namen im Text steht diese Kennung.
export interface MentionPick {
  kind: "member" | "channel";
  id: string;
  name: string;
}

function sign(pick: Pick<MentionPick, "kind">): string {
  return pick.kind === "member" ? "@" : "#";
}

// Der Text, den eine Auswahl ins Eingabefeld setzt.
export function pickText(pick: MentionPick): string {
  return sign(pick) + pick.name;
}

function isWord(char: string | undefined): boolean {
  return char !== undefined && WORD.test(char);
}

// Ob an dieser Stelle genau dieses Wort steht: kein Buchstabe davor (eine E-Mail-Adresse ist keine Mention) und keiner danach (`@Anna` steckt nicht in `@Annabel`).
function standsAt(text: string, index: number, word: string): boolean {
  return text.startsWith(word, index) && !isWord(text[index - 1]) && !isWord(text[index + word.length]);
}

// Macht aus dem Text des Eingabefelds den, den der Server speichert: Namen aus der Auswahl werden zu Kennungen. `broadcast`: Die Person darf hier `@channel` und `@here` verwenden; sonst bleiben beide Text. Tragen zwei Ausgewählte denselben Namen, gilt die frühere Auswahl.
export function encodeMentions(text: string, picks: readonly MentionPick[], broadcast: boolean): string {
  // Der längste Name zuerst: `@Anna Schmidt` ist nicht `@Anna` mit einem Wort dahinter.
  const known = [...picks].sort((left, right) => right.name.length - left.name.length);
  let encoded = "";
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char === "@" || char === "#") {
      const pick = known.find((entry) => sign(entry) === char && standsAt(text, index, pickText(entry)));
      if (pick !== undefined) {
        encoded += pick.kind === "member" ? `<@${pick.id}>` : `<#${pick.id}>`;
        index += pickText(pick).length;
        continue;
      }
      const scope = broadcast
        ? (["channel", "here"] as const).find((word) => standsAt(text, index, `@${word}`))
        : undefined;
      if (scope !== undefined) {
        encoded += `<@${scope}>`;
        index += scope.length + 1;
        continue;
      }
    }
    encoded += char;
    index += 1;
  }
  return encoded;
}

export interface DecodedText {
  text: string;
  picks: MentionPick[];
}

// Macht aus einem gespeicherten Text den, der im Eingabefeld steht. Eine Kennung, zu der kein Name bekannt ist, bleibt stehen, wie sie ist, und geht so auch wieder hinaus.
export function decodeMentions(
  body: string,
  members: readonly { id: string; name: string }[],
  channelName: (id: string) => string | null,
): DecodedText {
  const picks: MentionPick[] = [];
  const pick = (entry: MentionPick): string => {
    if (!picks.some((known) => known.kind === entry.kind && known.id === entry.id)) {
      picks.push(entry);
    }
    return pickText(entry);
  };
  const decoded = (part: MentionPart): string => {
    switch (part.kind) {
      case "text":
        return part.text;
      case "all":
        return `@${part.scope}`;
      case "member": {
        const member = members.find((entry) => entry.id === part.id);
        return member === undefined || member.name === ""
          ? `<@${part.id}>`
          : pick({ kind: "member", id: member.id, name: member.name });
      }
      case "conversation": {
        const name = channelName(part.id);
        return name === null ? `<#${part.id}>` : pick({ kind: "channel", id: part.id, name });
      }
    }
  };
  return { text: splitMentions(body).map(decoded).join(""), picks };
}

// Von der Auswahl bleibt, was noch im Text steht: Wer einen Namen wieder löscht, erwähnt niemanden.
export function usedPicks(text: string, picks: readonly MentionPick[]): MentionPick[] {
  return picks.filter((pick) => {
    const word = pickText(pick);
    for (let index = text.indexOf(word); index >= 0; index = text.indexOf(word, index + 1)) {
      if (standsAt(text, index, word)) {
        return true;
      }
    }
    return false;
  });
}

export function withPick(picks: readonly MentionPick[], pick: MentionPick): MentionPick[] {
  return picks.some((known) => known.kind === pick.kind && known.id === pick.id) ? [...picks] : [...picks, pick];
}

// Was an der Schreibmarke gerade getippt wird und eine Auswahlliste öffnet.
export interface Trigger {
  kind: "member" | "channel" | "emoji" | "command";
  // Der Text hinter dem Zeichen, nach dem die Liste sucht.
  query: string;
  // Wo das Zeichen steht und wo die Schreibmarke: Die Auswahl ersetzt, was dazwischen liegt.
  start: number;
  end: number;
}

const TRIGGER_SIGNS: Record<string, Trigger["kind"]> = { "@": "member", "#": "channel", ":": "emoji" };
const QUERY_MAX = 40;
// Ein Emoji sucht erst ab zwei Zeichen: Ein Doppelpunkt mit einem Buchstaben dahinter ist meist Text (`Notiz: a`, `:D`).
const EMOJI_QUERY_MIN = 2;

// Liest rückwärts von der Schreibmarke: `@`, `#` oder `:` am Anfang eines Worts mit dem, was dahinter getippt wurde; ein `/` nur als erstes Zeichen des Felds, solange noch kein Leerraum folgt.
export function triggerAt(text: string, caret: number): Trigger | null {
  const head = text.slice(0, caret);
  if (head.startsWith("/") && !head.startsWith("//") && !/\s/u.test(head)) {
    return { kind: "command", query: head.slice(1), start: 0, end: caret };
  }
  for (let index = caret - 1; index >= 0 && caret - index <= QUERY_MAX + 1; index -= 1) {
    const char = head[index];
    if (char === undefined || char === "\n") {
      return null;
    }
    const kind = TRIGGER_SIGNS[char];
    if (kind === undefined) {
      continue;
    }
    if (isWord(head[index - 1])) {
      // Mitten im Wort: eine E-Mail-Adresse, eine Uhrzeit.
      return null;
    }
    const query = head.slice(index + 1);
    // Ein Name darf aus zwei Wörtern bestehen, ein Emoji-Stichwort und ein Channel nicht. Am Leerzeichen endet die Suche: direkt hinter dem Zeichen und hinter einem fertigen Wort, etwa dem eben eingesetzten Namen.
    const spaces = query.split(" ").length - 1;
    if (query.startsWith(" ") || query.endsWith(" ") || spaces > (kind === "member" ? 1 : 0) || /[^\S ]/u.test(query)) {
      return null;
    }
    if (kind === "emoji" && (query.length < EMOJI_QUERY_MIN || !/^[\p{L}\p{N}_+-]+$/u.test(query))) {
      return null;
    }
    return { kind, query, start: index, end: caret };
  }
  return null;
}

// Setzt die Auswahl an die Stelle des Getippten, mit einem Leerzeichen dahinter; `caret` ist, wo danach weitergeschrieben wird.
export function insertAt(text: string, trigger: Pick<Trigger, "start" | "end">, inserted: string): Insertion {
  const tail = text.slice(trigger.end);
  const gap = tail.startsWith(" ") ? "" : " ";
  const head = text.slice(0, trigger.start) + inserted + gap;
  return { text: head + tail, caret: head.length + (gap === "" ? 1 : 0) };
}

export interface Insertion {
  text: string;
  caret: number;
}

// Ein Text, der mit `/` beginnt, ist ein Slash-Command; `//` leitet einen Text ein, der mit `/` beginnen soll (Spezifikation 3.10).
export type Submission = { kind: "message"; body: string } | { kind: "command"; text: string };

export function submissionOf(body: string): Submission {
  if (body.startsWith("//")) {
    return { kind: "message", body: body.slice(1) };
  }
  return body.startsWith("/") ? { kind: "command", text: body } : { kind: "message", body };
}
