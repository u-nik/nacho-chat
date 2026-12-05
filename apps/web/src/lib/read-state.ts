// Was über das Lesen einer Konversation gerade gilt.
export interface ReadingFacts {
  // Der Lesestand, den der Client kennt; null, wenn die Person der Konversation nicht angehört.
  lastReadSeq: number | null;
  // Die höchste geladene Sequenznummer: bis dahin hat gelesen, wer das Ende sieht.
  lastLoadedSeq: number;
  // Der Verlauf steht an seiner Stelle, sein unteres Ende ist zu sehen, und das Fenster ist sichtbar und im Fokus.
  watching: boolean;
  // Etwas ist als ungelesen markiert: Der Stand bleibt stehen, bis die Person weiterliest.
  held: boolean;
  // Eine Meldung ist schon unterwegs.
  reporting: boolean;
  // Eine eigene Nachricht ist unterwegs.
  sending: boolean;
  // Der Stand, dessen Meldung zuletzt scheiterte; er wird nicht in einer Schleife wiederholt.
  failedSeq: number | null;
}

// Ob der Lesestand jetzt zu melden ist: nur vorwärts, und nie neben einer eigenen Nachricht. Wer sendet, hat bis dahin gelesen; eine Meldung mit dem Stand von vorher, die der Server danach bearbeitet, setzte ihn hinter die eigene Nachricht zurück.
export function readReportDue(facts: ReadingFacts): boolean {
  return (
    facts.lastReadSeq !== null &&
    facts.watching &&
    !facts.held &&
    !facts.reporting &&
    !facts.sending &&
    facts.lastLoadedSeq > facts.lastReadSeq &&
    facts.lastLoadedSeq !== facts.failedSeq
  );
}
