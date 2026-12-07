// Ein Command auf dem Weg zum Server, solange nicht feststeht, dass er ankam.
export interface CommandAttempt {
  text: string;
  clientId: string;
}

// Unter welcher Kennung ein Command hinausgeht. Derselbe Text nach einem Fehlschlag trägt die Kennung des ersten Versuchs: Kam der doch an und nur die Antwort nicht, legt der Server keine zweite Nachricht an. `previous` ist null, sobald ein Versuch gelang oder die Person den Text geändert hat; dann ist auch derselbe Text ein neuer Command.
export function nextAttempt(previous: CommandAttempt | null, text: string, newId: () => string): CommandAttempt {
  return previous?.text === text ? previous : { text, clientId: newId() };
}
