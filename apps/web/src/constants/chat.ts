import { LIMITS } from "./limits.ts";

// Eine Seite des Verlaufs: so viele Nachrichten, wie der Server ohne Angabe liefert.
export const HISTORY_PAGE_SIZE = LIMITS.pageSizeDefault;

// Aufeinanderfolgende Nachrichten derselben Person stehen unter einem Kopf, solange sie so dicht folgen.
export const MESSAGE_GROUP_MS = 5 * 60 * 1000;

// So tief darf der Baum reichen, den der Parser aus einer Nachricht liest (ineinander gesteckte Zitate, Listen, Betonungen); darüber steht sie als Text da (src/lib/markdown-syntax.ts). Eine Liste in einer Liste sind vier Ebenen: weit über dem, was jemand tippt, und weit unter den rund zweitausend, an denen die Darstellung scheitert.
export const MARKDOWN_DEPTH_MAX = 100;
// Ein Text, der länger ist, wird nicht gelesen: Hinaus kann er ohnehin nicht, und das Eingabefeld läse ihn bei jedem Tastendruck.
export const MARKDOWN_LENGTH_MAX = 2 * LIMITS.messageLength;
// So viele gelesene Texte bleiben gemerkt.
export const MARKDOWN_READINGS_MAX = 200;
// Bis zu so vielen Zeichen liest die Seite einen Text sofort selbst: Auch ein mit Absicht gebauter braucht dafür nur Millisekunden. Längere liest ein Worker mit Zeitgrenze (src/lib/markdown-reader.ts).
export const MARKDOWN_SYNC_LENGTH = 1000;
// So lange darf das Lesen eines Textes im Worker dauern; was länger braucht, steht als Text da. Die Darstellung liest ihn danach noch einmal, auf der Seite. Ein gewöhnlicher Text der größten erlaubten Länge braucht gut ein Viertel davon.
export const MARKDOWN_TIME_MAX_MS = 50;
// Antwortet der Worker so lange nicht, steckt er in einem Text fest: Er wird beendet und neu gestartet.
export const MARKDOWN_WORKER_STALL_MS = 250;

// Der Zähler am Eingabefeld erscheint erst, wenn die Grenze in Sicht kommt.
export const COMPOSER_COUNTER_FROM = 0.9;

// Ab dem nächsten Wert zeigt ein Zähler nur noch „99+“.
export const UNREAD_BADGE_MAX = 99;

// So lange wartet der Lesestand, bevor er gemeldet wird: Wer nur durchblättert, löst keinen Aufruf je Nachricht aus.
export const READ_STATE_DELAY_MS = 400;

// So lange bleibt die Nachricht hervorgehoben, an der ein Permalink den Verlauf öffnet.
export const MESSAGE_HIGHLIGHT_MS = 3000;

// So dicht am unteren Ende gilt der Verlauf als „unten“ und folgt neuen Nachrichten.
export const HISTORY_END_THRESHOLD_PX = 48;

// So lange nach Rad, Finger, Rolltaste oder Griff zum Rollbalken gilt eine Bewegung des Verlaufs als die der Person.
export const USER_SCROLL_WINDOW_MS = 500;

// So viele Zeilen vor dem Rand des Geladenen beginnt das Nachladen, damit es beim Rollen selten sichtbar wird.
export const HISTORY_LOAD_MARGIN_ROWS = 8;

// Geschätzte Höhe einer Zeile des Verlaufs, bis sie gemessen ist.
export const HISTORY_ROW_ESTIMATE_PX = 48;

// So viel vom Text einer neuen Nachricht hören Screenreader.
export const ANNOUNCEMENT_LENGTH = 160;

// So lange ruht die Eingabe im Suchfeld von „Channels durchstöbern“, bevor sie zur Adresse und damit zur Abfrage wird.
export const CHANNEL_SEARCH_DELAY_MS = 300;

// So oft höchstens sagt das Eingabefeld, dass jemand tippt; so lange zeigen es die anderen, wenn nichts nachkommt (Spezifikation 5.8).
export const TYPING_SIGNAL_INTERVAL_MS = 3000;
export const TYPING_SHOWN_MS = 5000;

// Bis zu so vielen Tippenden stehen die Namen da; darüber heißt es „Mehrere Personen“.
export const TYPING_NAMES_MAX = 3;

// So lange nach der letzten Eingabe gilt jemand als da; so oft höchstens meldet der Tab, dass etwas getan wurde. Nach einer Meldung, die ein Alter nannte, wartet die nächste nicht (signals.ts).
export const ACTIVITY_WINDOW_MS = 10 * 60 * 1000;
export const ACTIVITY_SIGNAL_INTERVAL_MS = 60 * 1000;

// Wessen Status der Tab zeigt, sagt er dem Server gesammelt kurz nach dem Erscheinen und danach regelmäßig neu: So fällt auf, wenn ein Pod verschwunden ist, der jemanden als online gemeldet hat. Öfter als einmal je Sekunde nimmt der Server keine Liste an (Spezifikation 5.8).
export const PRESENCE_WATCH_DELAY_MS = 100;
export const PRESENCE_WATCH_PACE_MS = 1000;
export const PRESENCE_WATCH_INTERVAL_MS = 60 * 1000;
// So lange gilt ein Status, den der Server nicht wieder nennt: zwei ausgebliebene Antworten und etwas Luft. Danach zeigt der Tab keinen, statt einen alten für den aktuellen auszugeben.
export const PRESENCE_STALE_MS = 2.5 * PRESENCE_WATCH_INTERVAL_MS;

// Welche Konversation vorn steht, erfährt der Server kurz nach dem Wechsel und höchstens so oft: Wer mit der Tastatur durch die Seitenleiste läuft, sendet sonst mehr, als der Server einer Verbindung zugesteht.
export const FOCUS_SIGNAL_DELAY_MS = 50;
export const FOCUS_SIGNAL_INTERVAL_MS = 250;

// So viele Treffer zeigt die Suche der Emoji-Auswahl, so viele die Auswahlliste im Eingabefeld.
// So viel vom Text einer Ausgangsnachricht steht in der Ansicht „Threads“.
export const THREAD_SUMMARY_LENGTH = 200;
export const EMOJI_SEARCH_RESULTS = 64;
export const EMOJI_SUGGESTIONS = 8;
// So viele Einträge zeigt eine Auswahlliste des Eingabefelds höchstens; wer mehr braucht, tippt weiter.
export const SUGGESTIONS_MAX = 8;
// So viele Ziele zeigt der Schnellwechsler je Gruppe.
export const SWITCHER_GROUP_MAX = 6;

// Über diese Frist verteilt laden die Browser eines Space nach, was alle im selben Augenblick hören: dass sich seine Mitglieder geändert haben oder einer seiner öffentlichen Channels.
export const SPACE_RELOAD_SPREAD_MS = 1000;

// So lange sammelt der Browser Nachrichten aus einem Space mit stummen Konversationen, bevor er dessen Zähler einmal neu fragt.
export const UNREAD_RELOAD_PACE_MS = 1000;

// Der Abstand zwischen zwei Benachrichtigungen des Browsers: Trifft in der Zeit mehr ein, zeigt er danach nur das Neueste.
export const NOTIFICATION_PACE_MS = 1500;

// So lange hat der Push-Dienst des Browsers Zeit, die Anmeldung anzunehmen.
export const PUSH_SUBSCRIBE_MS = 15_000;

// So oft versucht der Browser es noch einmal, wenn der Server seine Adresse für Web Push gerade nicht annimmt.
export const PUSH_SIGN_UP_RETRIES = 2;

// Nach so langer Zeit versucht ein Tab noch einmal, den Service Worker zu registrieren, wenn es scheiterte.
export const WORKER_RETRY_MS = 60_000;
