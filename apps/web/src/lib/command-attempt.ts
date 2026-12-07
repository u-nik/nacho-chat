// A command on its way to the server, as long as it is not certain that it arrived.
export interface CommandAttempt {
  text: string;
  clientId: string;
}

// The ID under which a command goes out. The same text after a failure carries the ID of the first attempt: if that
// attempt did arrive and only the response did not, the server creates no second message. `previous` is null as soon as
// an attempt succeeded or the person changed the text; then even the same text is a new command.
export function nextAttempt(previous: CommandAttempt | null, text: string, newId: () => string): CommandAttempt {
  return previous?.text === text ? previous : { text, clientId: newId() };
}
