---
title: Nachrichten schreiben
description: Wie du Nachrichten schreibst, formatierst, sendest, änderst und löschst, wie du einen früheren Text zurückholst, wo Entwürfe bleiben und wie du einen Link zu einer Nachricht kopierst.
---

Schreiben können alle, die zu einer Unterhaltung gehören, außer in archivierten Channels und dort, wo [nur bestimmte Personen schreiben dürfen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen).

![Das Eingabefeld mit einer Nachricht, die mit einem Emoji des Space endet, der Leiste zum Formatieren, der Büroklammer, den Knöpfen zum Aufnehmen von Audio und Video, dem Knopf für die Priorität, dem Emoji-Knopf und dem Knopf zum Senden](../../../../assets/screenshots/de/messages/composer.webp)

## Eine Nachricht senden

1. Klick in das Feld am unteren Rand der Unterhaltung.
2. Schreib deinen Text, bis zu 10.000 Zeichen.
3. Drück <kbd>Enter</kbd> oder wähle **Senden**.

Das Feld ist eine Zeile hoch, bis du hineinklickst, und wieder, wenn du es verlässt. Dein Text bleibt stehen.

<kbd>Umschalt</kbd>+<kbd>Enter</kbd> beginnt eine neue Zeile. Auf einem Touchscreen beginnt <kbd>Enter</kbd> eine neue Zeile, und der Knopf sendet.

Ohne Verbindung steht an der Nachricht **Nicht gesendet.** Wähle dort **Erneut versuchen**, sobald du wieder online bist; sie kommt nicht doppelt an.

## Text formatieren

Markiere Text und nutze die Leiste, ein Tastenkürzel oder tippe die Zeichen von Markdown selbst. Nacho macht daraus beim Tippen die Formatierung. Die Leiste ist zu sehen, solange du schreibst; auf dem Telefon oder in einem schmalen Fenster öffnet sie der Knopf **Formatierung** unter dem Feld.

![Eine Nachricht mit einem Codeblock, Code in der Zeile und fettem Text im Verlauf](../../../../assets/screenshots/de/messages/formatted.webp)

| Format | Getippt | Kürzel |
| --- | --- | --- |
| Fett | `**Text**` | <kbd>Mod</kbd>+<kbd>B</kbd> |
| Kursiv | `*Text*` | <kbd>Mod</kbd>+<kbd>I</kbd> |
| Durchgestrichen | `~~Text~~` | <kbd>Mod</kbd>+<kbd>Umschalt</kbd>+<kbd>X</kbd> |
| Code in der Zeile | `` `Text` `` | <kbd>Mod</kbd>+<kbd>E</kbd> |
| Link | `[Text](https://example.com)` | <kbd>Mod</kbd>+<kbd>Umschalt</kbd>+<kbd>U</kbd> |
| Aufzählung | `- Punkt` | <kbd>Mod</kbd>+<kbd>Umschalt</kbd>+<kbd>8</kbd> |
| Nummerierte Liste | `1. Punkt` | <kbd>Mod</kbd>+<kbd>Umschalt</kbd>+<kbd>7</kbd> |
| Zitat | `> Text` | <kbd>Mod</kbd>+<kbd>Umschalt</kbd>+<kbd>9</kbd> |
| Codeblock | drei Backticks davor und danach | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Umschalt</kbd>+<kbd>C</kbd> |
| [Überschrift](#überschriften) | `# Text`, kleiner mit `##` und `###` | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Umschalt</kbd>+<kbd>1</kbd>, <kbd>2</kbd> oder <kbd>3</kbd> |
| [Tabelle](#tabellen) | senkrechte Striche zwischen den Zellen | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Umschalt</kbd>+<kbd>G</kbd> |
| [Formel](#formeln), wenn der Space sie hat | `$$x^2$$` | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Umschalt</kbd>+<kbd>M</kbd> |

Nenne nach den ersten drei Backticks die Sprache, etwa `js` oder `python`, dann erscheint der Codeblock in Farbe. HTML, Bilder in Markdown und waagerechte Linien gibt es nicht; sie bleiben einfacher Text.

![Das Feld mit einer Überschrift, einer Tabelle aus drei Spalten mit ausgerichteten Preisen und einer Formel in einer eigenen Zeile](../../../../assets/screenshots/de/messages/structure.webp)

### Überschriften

Das erste Menü der Leiste stellt die Größe der Zeile ein, in der du bist: **Text**, **Überschrift 1**, **Überschrift 2** oder **Überschrift 3**. Die nächste Zeile ist wieder Text. <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Umschalt</kbd>+<kbd>0</kbd> macht aus einer Überschrift wieder Text.

Ein `#` ohne Leerzeichen dahinter ist keine Überschrift: `#allgemein` bleibt ein Channel.

### Tabellen

1. Wähle in der Leiste **Tabelle**. Es erscheint eine Tabelle mit drei Spalten: eine Kopfzeile und darunter zwei Zeilen.
2. Schreib in die Zellen. <kbd>Tab</kbd> geht zur nächsten Zelle, <kbd>Umschalt</kbd>+<kbd>Tab</kbd> zur vorigen. Nach der letzten Zelle schreibst du unter der Tabelle weiter.
3. Um die Tabelle zu ändern, wähle denselben Knopf, während du in ihr bist. Er fügt Zeilen und Spalten hinzu und entfernt sie, richtet unter **Spalte ausrichten** eine Spalte aus und entfernt die Tabelle mit **Tabelle entfernen**.

- Eine Zelle fasst eine Zeile, und <kbd>Enter</kbd> sendet die Nachricht wie überall.
- Du kannst auch eine Tabelle aus einer Tabellenkalkulation oder von einer Webseite einfügen.
- Eine Tabelle hat bis zu 20 Spalten und 100 Zeilen. Eine größere kommt als Text an, und Nacho sagt es dir.
- Zum Tippen schreibst du die Kopfzeile mit senkrechten Strichen, etwa `| Posten | Preis |`, und darunter eine Zeile aus Strichen: `| --- | --- |`. Ein Doppelpunkt am Ende der Striche, `---:`, richtet die Spalte rechts aus.

Eine Tabelle, die breiter ist als die Nachricht, lässt sich darin seitlich verschieben.

### Formeln

Vorher muss ein Owner Formeln im Space [einschalten](../space/settings.md#formeln). Bis dahin hat die Leiste keinen Knopf dafür, und `$$x^2$$` bleibt der Text, den du getippt hast.

1. Wähle in der Leiste **Formel**.
2. Gib die Formel in LaTeX ein, etwa `E = mc^2`. Die Vorschau zeigt, wie sie aussieht.
3. Wähle **Im Text** oder **In einer eigenen Zeile** und dann **Übernehmen**.

![Der Dialog für eine Formel mit dem Quelltext, der Vorschau und der Position](../../../../assets/screenshots/de/messages/formula.webp)

Um eine Formel zu ändern, klick sie an oder geh mit den Pfeiltasten zu ihr und drück <kbd>Enter</kbd>.

Ein einzelnes Dollarzeichen ist nur ein Dollarzeichen; über Preise schreibst du also wie bisher. Kann Nacho eine Formel nicht lesen, zeigt die Nachricht ihren Quelltext. Willst du den Quelltext zeigen, nimm einen Codeblock mit der Sprache `latex`.

### Markdown in einem einfachen Feld schreiben

Wenn du lieber die Zeichen als das Ergebnis siehst, schalte **Formatierter Text** am Ende der Leiste aus. Die Wahl wird mit deinem Account gespeichert. Die Nachricht sieht in beiden Fällen gleich aus.

## Emoji

Wähle **Emoji einfügen** oder tippe `:` und einen Teil eines Namens, etwa `:party`, und wähle aus der Liste. Die Emoji deines Space stehen im Tab **Dieser Space**: [Emoji eines Space](../space/emoji.md). Du siehst sie schon beim Schreiben als Bild; das einfache Feld zeigt ihren Namen, etwa `:party:`. Eine Nachricht aus ein bis drei Emoji und sonst nichts zeigt sie groß.

Deine Hautfarbe für alle Emoji wählst du oben in der Emoji-Auswahl. Halte ein Emoji gedrückt oder klick mit der rechten Maustaste darauf, um einmal einen anderen Ton zu nehmen.

## Eine Nachricht ändern oder löschen

![Das Menü einer Nachricht mit ihren Aktionen](../../../../assets/screenshots/de/messages/actions.webp)

Zeig auf die Nachricht und öffne das Menü mit den drei Punkten. Auf dem Telefon hältst du die Nachricht gedrückt.

- **Bearbeiten** öffnet deine Nachricht zum Ändern, ohne zeitliche Grenze. Andere sehen daneben **(bearbeitet)**, aber nicht, was vorher darin stand; [du kannst es nachsehen](#einen-früheren-text-zurückholen).
- **Löschen …** entfernt Text und Dateien für alle. An ihrer Stelle bleibt die Zeile **Nachricht gelöscht**, damit Antworten ihren Zusammenhang behalten.

Deine letzte Nachricht korrigierst du ohne Maus: Drück <kbd>↑</kbd> im leeren Feld am unteren Rand. In einem Thread öffnet die Taste deine letzte Antwort. <kbd>Enter</kbd> speichert, <kbd>Esc</kbd> bricht ab, und du schreibst im Feld am unteren Rand weiter. Stehen schon viele neuere Nachrichten darunter, bewirkt die Taste vielleicht nichts; nimm dann das Menü.

Ein Space kann außerdem alle Nachrichten nach einer Zahl von Tagen löschen: [Aufbewahrung](../space/retention.md). Eine Nachricht, die kurz nach dem Lesen weg ist, ist eine [selbstlöschende Nachricht](./self-deleting.md).

Bearbeiten kannst du nur deine eigenen Nachrichten. In einem archivierten Channel lässt sich nichts ändern oder löschen. Owner, Admins und alle, deren [Rolle](../space/members-and-roles.md#eigene-rollen) **Nachrichten anderer löschen** erlaubt, können das; es steht dann im [Audit-Protokoll](../space/audit-log.md), ohne den Text.

## Einen früheren Text zurückholen

Nacho hebt auf, was in deiner Nachricht stand, bevor du sie bearbeitet hast. Das siehst nur du. Für alle anderen, auch für die Owner des Space, ist **(bearbeitet)** nur ein Wort: Es verrät nicht, was sich geändert hat und wie oft.

![Der Bearbeitungsverlauf einer Nachricht mit drei Texten, der neueste als aktuell gekennzeichnet, die anderen mit dem Knopf, der sie wiederherstellt](../../../../assets/screenshots/de/messages/edit-history.webp)

1. Wähle **(bearbeitet)** am Ende deiner Nachricht oder **Bearbeitungsverlauf** in ihrem Menü.
2. Such den Text, den du haben willst. Der neueste steht oben und ist mit **Aktuell** gekennzeichnet. Bei jedem steht, seit wann er in der Nachricht stand, und die [verbundene Anwendung](../integrations/ai-assistants.md), wenn eine ihn für dich geschrieben hat.
3. Wähle **Wiederherstellen**.

Danach steht dieser Text für alle wieder in der Nachricht, so als hättest du sie bearbeitet. Der ersetzte Text kommt in den Verlauf; du kannst es dir also anders überlegen.

- Nacho hebt je Nachricht bis zu 50 frühere Texte auf. Der erste bleibt immer; werden es mehr, gehen die ältesten der übrigen.
- Der Verlauf enthält nur Texte. Eine Datei, die du entfernt hast, bringt er nicht zurück.
- In einem archivierten Channel kannst du den Verlauf lesen, aber nichts wiederherstellen.
- Wird die Nachricht gelöscht, ob von dir, von jemand anderem oder durch die [Aufbewahrung](../space/retention.md), ist auch ihr Verlauf gelöscht.

## Auf eine Nachricht verweisen

- **Link kopieren** gibt dir eine Adresse, die genau zu dieser Nachricht führt. Sie funktioniert nur für alle, die zur Unterhaltung gehören.
- **Als ungelesen markieren** setzt die Nachricht und alles danach auf ungelesen.
- **Für später speichern** hebt die Nachricht nur für dich auf und erinnert dich daran, wenn du willst: [Nachrichten für später speichern](./saved.md).
- Soll eine Nachricht für alle griffbereit bleiben, [hefte sie an](./pins.md).
- Sollen Leute in einer anderen Unterhaltung sie sehen, [leite sie weiter](./forward.md).

## Vorschauen für Links

Zu den ersten drei Links einer Nachricht zeigt Nacho eine Karte mit Titel, Beschreibung und Bild der Seite. Willst du das bei einer deiner Nachrichten nicht, wähle an der Karte **Vorschau entfernen**. In den [Einstellungen](../space/settings.md#nachrichten) lassen sich Vorschauen für den ganzen Space abschalten. Nachrichten, die über eine [verbundene Anwendung](../integrations/ai-assistants.md) geschrieben wurden, bekommen keine.

## Entwürfe

Was du nicht gesendet hast, bleibt für jede Unterhaltung und jeden Thread getrennt im Feld stehen, bis du zurückkommst. Nacho speichert es kurz nachdem du aufhörst zu tippen: Was du auf einem Gerät anfängst, kannst du auf einem anderen zu Ende schreiben. Niemand außer dir sieht einen Entwurf, auch nicht die Owner des Space.

Ein Stift in der Seitenleiste zeigt, in welcher Unterhaltung ein Entwurf wartet. Alle zusammen findest du in der Seitenleiste unter **Entwürfe und Geplantes**:

![Die Liste der Entwürfe mit dem Ort, dem Anfang des Textes und den Aktionen zum Weiterschreiben und Löschen](../../../../assets/screenshots/de/messages/drafts.webp)

- **Weiterschreiben** bringt dich zum Feld mit dem Text.
- **Löschen** entfernt den Entwurf auf allen deinen Geräten, zusammen mit den Dateien, die du auf diesem daran angehängt hast, und einer [Aufnahme](./clips.md), die dort wartet.

Auch wenn du das Feld leerst oder die Nachricht sendest, ist der Entwurf weg.

Gut zu wissen:

- Schreibst du an derselben Stelle auf zwei Geräten, gilt die letzte Änderung. Während du in einem Feld tippst, ersetzt Nacho den Text darin nicht.
- Angehängte Dateien bleiben auf dem Gerät, auf dem du sie angehängt hast. Auf deinen anderen Geräten steht am Entwurf, dass dort welche warten.
- Die [Priorität](./priority.md), die du gewählt hast, merkt sich ein Entwurf nicht.
- Ohne Verbindung bleibt ein Entwurf auf dem Gerät und wird gespeichert, sobald sie wieder da ist. Meldest du dich vorher ab, fragt Nacho erst nach.
- Ein Entwurf in einem archivierten Channel bleibt in der Liste, zum Kopieren oder Löschen. Das gilt auch, wo [nur bestimmte Personen schreiben dürfen](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen) und du nicht dazugehörst. Verlässt du eine Unterhaltung oder den Space oder wird der Channel gelöscht, werden deine Entwürfe dort gelöscht.
- Nacho speichert bis zu 200 Entwürfe je Person und Space. Weitere bleiben auf dem Gerät und sind mit **Nur auf diesem Gerät** gekennzeichnet.

## Verwandte Seiten

- [Threads](./threads.md) halten eine längere Diskussion aus dem Weg.
- [Erwähnungen](./mentions.md) sorgen dafür, dass jemand eine Nachricht sieht.
- [Priorität und Bestätigung](./priority.md) kennzeichnen eine Nachricht als wichtig oder dringend und bitten alle, sie zu bestätigen.
- [Später senden](./schedule.md) plant eine Nachricht.
