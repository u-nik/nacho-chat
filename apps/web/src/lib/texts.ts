// What the components do with the texts of a language (src/messages) besides showing them.

// A text of a group in which only some name a value, such as the limit in "too long": it takes from `values` what it
// names.
export function textWith<Values>(text: string | ((values: Values) => string), values: Values): string {
  return typeof text === "string" ? text : text(values);
}

// Where a text or a group of texts stands in `Group`, by the keys on the way there: `role.updated` for `updated` in
// `role`. The API names actions, permissions and event types like that, and the scopes of a token with a colon.
export type TextId<Group> = {
  [Key in keyof Group & string]: Group[Key] extends string | ((values: never) => string)
    ? Key
    : Key | `${Key}${"." | ":"}${TextId<Group[Key]>}`;
}[keyof Group & string];

// What stands there.
export type TextAt<Group, Id extends string> = Id extends keyof Group
  ? Group[Id]
  : Id extends `${infer Key}${"." | ":"}${infer Rest}`
    ? Key extends keyof Group
      ? TextAt<Group[Key], Rest>
      : never
    : never;

function at(group: unknown, id: string): unknown {
  return id
    .split(/[.:]/)
    .reduce<unknown>(
      (found, key) =>
        typeof found === "object" && found !== null && Object.hasOwn(found, key)
          ? (found as Readonly<Record<string, unknown>>)[key]
          : undefined,
      group,
    );
}

// The text for an identifier the client knows; one that has no text is a type error.
export function textAt<Group, Id extends TextId<Group>>(group: Group, id: Id): TextAt<Group, Id> {
  return at(group, id) as TextAt<Group, Id>;
}

// The text for an identifier a later server may have added; undefined for one without a text.
export function findText(group: object, id: string): string | undefined {
  const found = at(group, id);
  return typeof found === "string" ? found : undefined;
}

// Stands for what is no text; Unicode has the character for that.
const MARK = "\uFFFC";

// What a sentence says before and after something in it that is no text, such as a picture: `sentence` puts the mark it
// is given in that place.
export function textAround(sentence: (mark: string) => string): readonly [before: string, after: string] {
  const [before = "", after = ""] = sentence(MARK).split(MARK);
  return [before, after];
}
