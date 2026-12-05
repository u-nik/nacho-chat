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

// Ein Behälter, in dem ein Zaun stehen kann: ein Zitat oder ein Listenpunkt, dessen Inhalt um `indent` Zeichen eingerückt ist.
type Container = { kind: "quote" } | { kind: "item"; indent: number };

interface OpenFence {
  start: number;
  char: string;
  length: number;
  containers: readonly Container[];
}

const ITEM_MARKER = /(?:[-*+]|\d{1,9}[.)])(?=[ \t])/uy;
const FENCE_MARK = /(`{3,}|~{3,})(.*)$/uy;

// Wie viele Leerzeichen und Tabs ab der Stelle stehen. Gezählt wird von Hand: Die Zeile einer fremden Nachricht darf aus zehntausend Leerzeichen bestehen, ohne dass ein Muster sich daran festliest.
function indentAt(line: string, at: number): number {
  let end = at;
  while (line[end] === " " || line[end] === "\t") {
    end += 1;
  }
  return end - at;
}

// Ob die Zeile einen Zaun öffnet, und in welchen Behältern: hinter den Zeichen von Zitaten und Listenpunkten, jeweils höchstens drei Leerzeichen eingerückt. Weiter eingerückt ist es kein Zaun.
function openingFence(line: string): { containers: Container[]; mark: string; rest: string } | null {
  const containers: Container[] = [];
  let at = 0;
  for (;;) {
    const indent = indentAt(line, at);
    if (indent > 3) {
      return null;
    }
    const next = at + indent;
    if (line[next] === ">") {
      containers.push({ kind: "quote" });
      at = next + (line[next + 1] === " " ? 2 : 1);
      continue;
    }
    ITEM_MARKER.lastIndex = next;
    const marker = ITEM_MARKER.exec(line);
    if (marker !== null) {
      const after = next + marker[0].length;
      const gap = indentAt(line, after);
      // Mehr als vier Leerzeichen hinter dem Zeichen: Der Inhalt beginnt nach einem, der Rest ist Einrückung.
      const width = gap > 4 ? 1 : gap;
      containers.push({ kind: "item", indent: after + width - at });
      at = after + width;
      continue;
    }
    FENCE_MARK.lastIndex = next;
    const fence = FENCE_MARK.exec(line);
    return fence === null ? null : { containers, mark: fence[1] ?? "", rest: fence[2] ?? "" };
  }
}

// Wo in der Zeile der Inhalt der Behälter beginnt; null, wenn sie einem davon nicht mehr angehört. Ein Zitat endet mit der ersten Zeile ohne sein Zeichen, ein Listenpunkt mit der ersten, die weniger eingerückt ist als sein Inhalt und nicht leer.
function insideContainers(line: string, containers: readonly Container[]): number | null {
  let at = 0;
  for (const container of containers) {
    const indent = indentAt(line, at);
    if (container.kind === "quote") {
      if (indent > 3 || line[at + indent] !== ">") {
        return null;
      }
      at += indent + (line[at + indent + 1] === " " ? 2 : 1);
    } else if (at + indent >= line.length) {
      return line.length;
    } else if (indent < container.indent) {
      return null;
    } else {
      at += container.indent;
    }
  }
  return at;
}

// Ob die Zeile ab der Stelle den Zaun schließt: dasselbe Zeichen, mindestens so oft, und dahinter nichts.
function closesFence(line: string, at: number, fence: OpenFence): boolean {
  const indent = indentAt(line, at);
  let end = at + indent;
  while (line[end] === fence.char) {
    end += 1;
  }
  return indent <= 3 && end - at - indent >= fence.length && line.slice(end).trim() === "";
}

const BLANK_LINE = /^[ \t]*(?:\n|$)/u;

// Ob vor der Stelle eine ungerade Zahl von Rückstrichen steht: Dann ist das Zeichen dort maskiert und nur ein Zeichen.
function escaped(text: string, index: number): boolean {
  let slashes = 0;
  while (text[index - 1 - slashes] === "\\") {
    slashes += 1;
  }
  return slashes % 2 === 1;
}

// Wo die nächste Folge aus genau `length` Backticks steht; -1, wenn der Absatz vorher endet.
function closingTicks(text: string, from: number, to: number, length: number): number {
  let index = from;
  while (index < to) {
    const char = text[index];
    if (char === "\n" && BLANK_LINE.test(text.slice(index + 1, to))) {
      return -1;
    }
    if (char !== "`") {
      index += 1;
      continue;
    }
    let end = index;
    while (end < to && text[end] === "`") {
      end += 1;
    }
    if (end - index === length) {
      return index;
    }
    index = end;
  }
  return -1;
}

// Wo im Text Code steht, von vorn nach hinten: zwischen Zäunen aus mindestens drei Backticks oder Tilden am Anfang einer Zeile, auch der eines Listenpunkts oder Zitats, und zwischen zwei gleich langen Folgen von Backticks in einem Absatz. Ein offener Zaun reicht bis zum Ende seines Behälters, ohne einen bis zum Ende des Textes. Code, den nur seine Einrückung dazu macht, zählt nicht dazu: Ob eine Einrückung Code ist, hängt an der Liste darüber.
export function codeRanges(text: string): [start: number, end: number][] {
  const ranges: [number, number][] = [];
  const inline = (from: number, to: number) => {
    let index = from;
    while (index < to) {
      // Ein maskierter Backtick beginnt keinen Code; beenden kann er ihn, denn in Code gilt kein Rückstrich.
      if (text[index] !== "`" || escaped(text, index)) {
        index += 1;
        continue;
      }
      let end = index;
      while (end < to && text[end] === "`") {
        end += 1;
      }
      const close = closingTicks(text, end, to, end - index);
      if (close >= 0) {
        ranges.push([index, close + end - index]);
      }
      index = close < 0 ? end : close + end - index;
    }
  };
  let fence: OpenFence | null = null;
  let prose = 0;
  let offset = 0;
  for (const line of text.split("\n")) {
    const inside = fence === null ? null : insideContainers(line, fence.containers);
    if (fence !== null && inside !== null) {
      if (closesFence(line, inside, fence)) {
        ranges.push([fence.start, offset + line.length]);
        fence = null;
        prose = offset + line.length;
      }
      offset += line.length + 1;
      continue;
    }
    if (fence !== null) {
      // Der Behälter endet vor dieser Zeile und der Zaun mit ihm; die Zeile selbst ist wieder Text.
      ranges.push([fence.start, offset - 1]);
      fence = null;
      prose = offset;
    }
    const opening = openingFence(line);
    // Hinter einem Zaun aus Backticks steht keiner mehr: Sonst ist es Code in der Zeile.
    if (opening !== null && !(opening.mark.startsWith("`") && opening.rest.includes("`"))) {
      inline(prose, offset);
      fence = {
        start: offset,
        char: opening.mark.charAt(0),
        length: opening.mark.length,
        containers: opening.containers,
      };
    }
    offset += line.length + 1;
  }
  if (fence === null) {
    inline(prose, text.length);
  } else {
    ranges.push([fence.start, text.length]);
  }
  return ranges;
}

// Der Text in Stücken, abwechselnd Text und Code.
function pieces(text: string): { code: boolean; text: string }[] {
  const parts: { code: boolean; text: string }[] = [];
  let end = 0;
  for (const [start, stop] of codeRanges(text)) {
    parts.push({ code: false, text: text.slice(end, start) }, { code: true, text: text.slice(start, stop) });
    end = stop;
  }
  parts.push({ code: false, text: text.slice(end) });
  return parts.filter((part) => part.text !== "");
}

// Macht aus dem Text des Eingabefelds den, den der Server speichert: Namen aus der Auswahl werden zu Kennungen. `broadcast`: Die Person darf hier `@channel` und `@here` verwenden; sonst bleiben beide Text. Tragen zwei Ausgewählte denselben Namen (nach dem Bearbeiten einer Nachricht, die beide nennt), gilt die erste. In Code bleibt alles, wie es getippt wurde: Der Verlauf zeigt dort keine Namen für Kennungen.
export function encodeMentions(text: string, picks: readonly MentionPick[], broadcast: boolean): string {
  // Der längste Name zuerst: `@Anna Schmidt` ist nicht `@Anna` mit einem Wort dahinter.
  const known = [...picks].sort((left, right) => right.name.length - left.name.length);
  const code = codeRanges(text);
  let encoded = "";
  let index = 0;
  while (index < text.length) {
    const [start, stop] = code.find((range) => range[1] > index) ?? [text.length, text.length];
    if (start <= index) {
      encoded += text.slice(index, stop);
      index = stop;
      continue;
    }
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

// Macht aus einem gespeicherten Text den, der im Eingabefeld steht. Eine Kennung, zu der kein Name bekannt ist, bleibt stehen, wie sie ist, und geht so auch wieder hinaus; ebenso eine in Code.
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
  const text = pieces(body)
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
