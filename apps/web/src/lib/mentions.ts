import { type CodeRange, codeRanges } from "./markdown-syntax.ts";

type CodeOf = (text: string) => readonly CodeRange[];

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

// Die Kennung, wie sie im Text steht.
export function mentionToken(part: Exclude<MentionPart, { kind: "text" }>): string {
  switch (part.kind) {
    case "member":
      return `<@${part.id}>`;
    case "all":
      return `<@${part.scope}>`;
    case "conversation":
      return `<#${part.id}>`;
  }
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

// Der Text in Stücken, abwechselnd Text und Code.
function pieces(text: string, codeOf: CodeOf): { code: boolean; text: string }[] {
  const parts: { code: boolean; text: string }[] = [];
  let end = 0;
  for (const [start, stop] of codeOf(text)) {
    parts.push({ code: false, text: text.slice(end, start) }, { code: true, text: text.slice(start, stop) });
    end = stop;
  }
  parts.push({ code: false, text: text.slice(end) });
  return parts.filter((part) => part.text !== "");
}

const SIGN = /[@#]/g;

// Macht aus dem Text des Eingabefelds den, den der Server speichert: Namen aus der Auswahl werden zu Kennungen. `broadcast`: Die Person darf hier `@channel` und `@here` verwenden; sonst bleiben beide Text. Tragen zwei Ausgewählte denselben Namen (nach dem Bearbeiten einer Nachricht, die beide nennt), gilt die erste. In Code bleibt alles, wie es getippt wurde: Der Verlauf zeigt dort keine Namen für Kennungen.
export function encodeMentions(text: string, picks: readonly MentionPick[], broadcast: boolean): string {
  // Der längste Name zuerst: `@Anna Schmidt` ist nicht `@Anna` mit einem Wort dahinter.
  const known = [...picks].sort((left, right) => right.name.length - left.name.length);
  // Was an der Stelle zur Kennung würde, und wie viel Text es ersetzt.
  const tokenAt = (index: number): { token: string; length: number } | null => {
    const pick = known.find((entry) => standsAt(text, index, pickText(entry)));
    if (pick !== undefined) {
      return { token: pick.kind === "member" ? `<@${pick.id}>` : `<#${pick.id}>`, length: pickText(pick).length };
    }
    const scope = broadcast
      ? (["channel", "here"] as const).find((word) => standsAt(text, index, `@${word}`))
      : undefined;
    return scope === undefined ? null : { token: `<@${scope}>`, length: scope.length + 1 };
  };
  // Ob die Stelle in Code liegt. Gelesen wird der Text erst, wenn es darauf ankommt: Das Eingabefeld fragt bei jedem Tastendruck, und meist steht nichts da, was eine Kennung würde. Die Stellen kommen von vorn nach hinten, die Bereiche auch.
  let code: readonly CodeRange[] | null = null;
  let next = 0;
  const inCode = (index: number): boolean => {
    code ??= codeRanges(text);
    while (next < code.length && (code[next]?.[1] ?? 0) <= index) {
      next += 1;
    }
    const range = code[next];
    return range !== undefined && range[0] <= index;
  };
  let encoded = "";
  let end = 0;
  for (const { index } of text.matchAll(SIGN)) {
    // Ein Zeichen im Namen, der eben ersetzt wurde, beginnt nichts.
    const found = index < end ? null : tokenAt(index);
    if (found !== null && !inCode(index)) {
      encoded += text.slice(end, index) + found.token;
      end = index + found.length;
    }
  }
  return encoded + text.slice(end);
}

export interface DecodedText {
  text: string;
  picks: MentionPick[];
}

// Macht aus einem gespeicherten Text den, der im Eingabefeld steht. Eine Kennung, zu der kein Name bekannt ist, bleibt stehen, wie sie ist, und geht so auch wieder hinaus; ebenso eine in Code. `codeOf` sagt, wo Code steht; für eine Zusammenfassung, die nichts zurückschickt, genügt, was ohne Warten bekannt ist (knownCodeRanges).
export function decodeMentions(
  body: string,
  members: readonly { id: string; name: string }[],
  channelName: (id: string) => string | null,
  codeOf: CodeOf = codeRanges,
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
  // Ohne Kennung bleibt der Text, wie er ist, und niemand muss ihn lesen.
  if (!body.includes("<@") && !body.includes("<#")) {
    return { text: body, picks };
  }
  const text = pieces(body, codeOf)
    .map((piece) => (piece.code ? piece.text : splitMentions(piece.text).map(decoded).join("")))
    .join("");
  return { text, picks };
}

// Von der Auswahl zählt, was im Text steht: Wer einen Namen löscht, erwähnt niemanden.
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

// Merkt eine Auswahl. Unter einem Namen gilt die jüngste: Wer einen Namen löscht und einen anderen wählt, der genauso heißt, meint den zweiten.
export function withPick(picks: readonly MentionPick[], pick: MentionPick): MentionPick[] {
  const word = pickText(pick);
  return [...picks.filter((known) => pickText(known) !== word), pick];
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

// Der Name des Commands, mit dem ein Text beginnt, wie der Server ihn liest: bis zum ersten Leerraum, ohne Unterschied zwischen Groß- und Kleinschreibung.
export function commandName(text: string): string {
  return (/^\/(\S*)/u.exec(text)?.[1] ?? "").toLowerCase();
}

// Der Text, mit dem ein Command hinausgeht. Kennungen trägt er nur, wo die Argumente Mitglieder und Channels nennen (`mentions` in der Liste des Servers); der Text von `/topic` bleibt, wie er getippt wurde. Einen Command, den die Liste nicht kennt, beurteilt der Server.
export function commandText(
  typed: string,
  encoded: string,
  commands: readonly { name: string; mentions: boolean }[],
): string {
  const name = commandName(typed);
  const known = commands.find((command) => command.name.toLowerCase() === name);
  return known?.mentions === false ? typed : encoded;
}
