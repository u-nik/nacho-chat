// What the components do with the texts of a language (src/messages) besides showing them.

// A text of a group in which only some name a value, such as the limit in "too long": it takes from `values` what it
// names.
export function textWith<Values>(text: string | ((values: Values) => string), values: Values): string {
  return typeof text === "string" ? text : text(values);
}

// Stands for what is no text; Unicode has the character for that.
const MARK = "\uFFFC";

// What a sentence says before and after something in it that is no text, such as a picture: `sentence` puts the mark it
// is given in that place.
export function textAround(sentence: (mark: string) => string): readonly [before: string, after: string] {
  const [before = "", after = ""] = sentence(MARK).split(MARK);
  return [before, after];
}
