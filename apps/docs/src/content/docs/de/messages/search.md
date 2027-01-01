---
title: Suche
description: Wie du Nachrichten und Dateien findest, sie nach Zeit oder Relevanz sortierst, die Suche nach Unterhaltung, Person und Zeit einengst und wann sie Wortteile findet.
---

Wähle **Suche** in der Seitenleiste oder drück <kbd>Mod</kbd>+<kbd>Umschalt</kbd>+<kbd>F</kbd>.

![Die Suche mit einem Begriff, den Filtern, der Reihenfolge und den hervorgehobenen Treffern](../../../../assets/screenshots/de/messages/search.webp)

## Suchen

1. Gib ein oder mehrere Wörter ein und drück <kbd>Enter</kbd>.
2. Klick auf einen Treffer, um die Nachricht in ihrer Unterhaltung zu öffnen.

Du kannst auch in jeder Unterhaltung mit `/search Begriff` beginnen.

| Du gibst ein | Das findet |
| --- | --- |
| `Plan Start` | Nachrichten mit beiden Wörtern, in beliebiger Reihenfolge und Form (auch „Pläne“) |
| `Start pla` | Nachrichten mit „Start“ und einem Wort, das mit „pla“ beginnt, etwa „Plan“ oder „Planung“ |
| `"Plan zum Start"` | genau diese Wortfolge |
| `Plan or Entwurf` | Nachrichten mit mindestens einem der Wörter |
| `Plan -Entwurf` | Nachrichten mit „Plan“, aber ohne „Entwurf“ |

## Die Treffer sortieren

Wähle unter **Reihenfolge**, was zuerst kommt:

- **Neueste** – die jüngste Nachricht. So beginnt jede Suche.
- **Relevanteste** – die Nachricht, in der deine Wörter am häufigsten und am dichtesten beieinander stehen. Das ganze Wort kommt vor längeren, die nur damit beginnen. Ältere Nachrichten zählen weniger; passen zwei gleich gut, kommt die neuere zuerst.

**Relevanteste** hilft, wenn du eine ältere Nachricht suchst und viele neuere dasselbe Wort enthalten. Die Liste endet nach 500 Treffern: Wo Nacho [Wortteile](#wortteile) findet, sind es die besten von allen, sonst die neuesten 500 nach Relevanz sortiert, wobei ältere Nachrichten mit dem ganzen Wort den Platz derer einnehmen, die nur dessen Anfang enthalten. Gibt es mehr, steht das über den Treffern; enge die Suche ein, um an die anderen zu kommen.

## Die Suche einengen

- **Konversation** – nur ein Channel oder eine Direktnachricht.
- **Geschrieben von** – nur Nachrichten einer Person.
- **Von** und **Bis** – ein Zeitraum in Tagen, beide eingeschlossen.
- **Nur Nachrichten mit Datei** – nur Nachrichten mit Anhang.
- **Nur Nachrichten mit Link** – nur Nachrichten mit einem Link zu einer anderen Website. Ein Link in einer [weitergeleiteten Nachricht](./forward.md) zählt mit, Links auf Nachrichten und Channels in Nacho nicht.
- **Nur Antworten in Threads** – nur Antworten, auch solche, die zusätzlich im Channel stehen.

Du kannst alle kombinieren. **Filter zurücksetzen** leert sie und lässt die Reihenfolge stehen. Die Suche steht mit ihren Filtern und ihrer Reihenfolge in der Adresse; du kannst sie als Lesezeichen speichern oder jemandem schicken. Zu sehen bekommt die Person nur, was sie lesen darf.

## Was durchsucht wird

- Nachrichten, Antworten in Threads und die Namen von Dateien, in allen Unterhaltungen, zu denen du gehörst, auch in archivierten Channels.
- Nicht der Inhalt von Dateien, keine gelöschten Nachrichten und keine öffentlichen Channels, denen du nicht beigetreten bist. Tritt dem Channel bei, um ihn zu durchsuchen.
- Ganze Wörter und ihre Formen. Vom letzten Wort reicht der Anfang, ab drei Zeichen: „Schwarz“ findet „Schwarzbrett“. In Anführungszeichen, hinter einem Minus und bei sehr häufigen Wörtern wie „ein“ oder „auf“, die die Suche übergeht, gilt das nicht.
- Keine Tippfehler. Ob auch [Wortteile](#wortteile) zählen, sodass „Brett“ „Schwarzbrett“ findet, hängt von der Installation ab.
- Erwähnungen sind kein Text. Um Nachrichten einer Person zu finden, nimm **Geschrieben von**.

Eine Suche hat höchstens 200 Zeichen. Die Wortformen richten sich nach der Suchsprache des Space, Deutsch oder Englisch. Owner, Admins und alle, deren [Rolle](../space/members-and-roles.md#eigene-rollen) **Space verwalten** erlaubt, wählen sie in den [Einstellungen](../space/settings.md).

## Wortteile

Auf manchen Installationen findet die Suche deine Wörter auch innerhalb anderer Wörter, in Nachrichten und in den Namen von Dateien: „Brett“ findet „Schwarzbrett“. Ob deine das kann, steht unter dem Suchfeld.

- Ein Wort braucht dafür mindestens drei Zeichen. Ein kürzeres wird nur als ganzes Wort gefunden.
- Wörter in Anführungszeichen bleiben eine Folge ganzer Wörter. `-Brett` lässt Nachrichten mit „Brett“ weg, nicht aber die mit „Schwarzbrett“.
- Mit **Relevanteste** kommen Nachrichten mit dem ganzen Wort zuerst.
- Eine neue Nachricht wird einige Sekunden nach dem Senden gefunden.

Steht über den Treffern **Wortteile werden gerade nicht durchsucht**, findet die Suche vorerst nur ganze Wörter und vom letzten auch den Anfang. Versuch es später noch einmal.

## Du suchst einen Channel oder eine Person?

Dafür ist der [Schnellwechsler](../start/interface.md#mit-dem-schnellwechsler-überallhin) (<kbd>Mod</kbd>+<kbd>K</kbd>) schneller.
