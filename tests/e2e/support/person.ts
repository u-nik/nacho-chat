import { unique } from "./unique.ts";

export interface Person {
  email: string;
  password: string;
  /** The name the person enters at the first sign-in; unique per person, so that tests find them in lists. */
  name: string;
}

/** A person who does not exist yet. */
export function newPerson(): Person {
  const id = unique();
  return { email: `e2e-${id}@example.com`, password: `nacho-e2e-${id}`, name: `E2E ${id}` };
}
