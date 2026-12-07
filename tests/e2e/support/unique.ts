let counter = 0;

/** An identifier that exists in no other test and no other run; suitable for addresses and slugs. */
export function unique(): string {
  counter += 1;
  return `${Date.now().toString(36)}-${process.pid}-${counter}`;
}
