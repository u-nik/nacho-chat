import { readAccountValue, removeAccountValue, writeAccountValue } from "./storage.ts";

// Ein Entwurf je Konversation, am Gerät und je Account; er übersteht den Wechsel der Konversation und das Neuladen.
export function readDraft(accountId: string, conversationId: string): string {
  return readAccountValue(accountId, `draft:${conversationId}`) ?? "";
}

// Ein leeres Feld hinterlässt keinen Eintrag.
export function writeDraft(accountId: string, conversationId: string, text: string): void {
  if (text === "") {
    removeAccountValue(accountId, `draft:${conversationId}`);
  } else {
    writeAccountValue(accountId, `draft:${conversationId}`, text);
  }
}
