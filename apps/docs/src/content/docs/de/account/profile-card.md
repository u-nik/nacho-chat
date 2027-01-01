---
title: Die Profilkarte
description: Wie du siehst, wer jemand ist, wie spät es dort ist und wie du die Person erreichst, was auf deiner eigenen Karte steht und wer was davon sieht.
---

Ein Klick auf einen Namen oder ein Bild öffnet die Profilkarte der Person. Sie sagt dir, wer das ist, ob es gerade passt und wie du die Person erreichst.

## Die Karte einer Person öffnen

Klick auf den Namen oder das Bild

- an einer Nachricht oder Antwort,
- in einer [Erwähnung](../messages/mentions.md) im Text,
- in der Mitgliederliste und bei den Mitgliedern eines Channels oder einer Gruppe,
- unter [**Wer schreiben darf**](../channels/manage.md#nur-bestimmte-personen-schreiben-lassen) in den Details eines Channels,
- in der Liste, wer auf eine Nachricht reagiert hat,
- in der Liste, wer eine Nachricht [bestätigt](../messages/priority.md#sehen-wer-bestätigt-hat) hat und wer nicht, oder
- ganz oben in einer Direktnachricht.

Mit der Tastatur gehst du mit <kbd>Tab</kbd> zum Namen und drückst <kbd>Enter</kbd>. <kbd>Esc</kbd> schließt die Karte. In einem schmalen Fenster kommt sie von unten.

![Eine Nachricht, an der die Profilkarte der Autorin offen ist, mit Titel, Rolle, Status, Ortszeit, E-Mail-Adresse, Telefonnummer und den Buttons für eine Nachricht und eine Erwähnung](../../../../assets/screenshots/de/account/profile-card.webp)

## Was darauf steht

| Auf der Karte | Was es ist |
| --- | --- |
| Name und Bild | Wie die Person sie für diesen Space festgelegt hat. Heißt ihr Account anders, steht dieser Name darunter. |
| Titel | Was die Person macht, in ihren eigenen Worten. |
| Rolle | Owner, Admin, Mitglied oder Gast, oder eine Rolle, die dein Space selbst angelegt hat, mit ihrem Namen. Ein Bot ist als solcher markiert, und jemand aus einem anderen Space mit dem Namen dieses Space. |
| Status | Ob die Person online ist, und der [Status](./status.md), den sie gesetzt hat. |
| **Ortszeit** | Wie spät es bei der Person ist und wie weit das von deiner Zeit abweicht. |
| **E-Mail-Adresse**, **Telefon** | Wie du sie außerhalb von Nacho erreichst. Der Button neben der Adresse kopiert sie. |
| **Mitglied seit** | Seit wann sie zum Space gehört. |

Was eine Person nicht ausgefüllt hat, fehlt. Hat jemand den Space verlassen, zeigt die Karte nur den Namen und **Nicht mehr in diesem Space**. Wessen Nachrichten mit einem [Import aus Slack](../space/import.md#wem-die-nachrichten-gehören) kamen und wer nicht zum Space gehört, hat eine Karte mit dem Namen und **Importiert**; Owner sehen dort auch die E-Mail-Adresse, um die Person einzuladen.

## Was du von dort aus tun kannst

- **Nachricht** öffnet deine Direktnachricht mit der Person.
- **Erwähnen** setzt den Namen in die Nachricht, die du gerade schreibst. Es erscheint dort, wo du schreiben kannst, nicht in der Mitgliederliste.
- **Mitglied verwalten** führt zur [Mitgliederliste](../space/members-and-roles.md). Das sehen Owner, Admins und alle, deren [Rolle](../space/members-and-roles.md#eigene-rollen) **Mitglieder verwalten** erlaubt, bei den Personen, die sie verwalten dürfen.
- Auf deiner eigenen Karte öffnet **Profil bearbeiten** dein Profil in diesem Space.

## Deine eigene Karte ausfüllen

1. Klick auf deinen eigenen Namen, zum Beispiel an einer deiner Nachrichten, und wähle **Profil bearbeiten**.
2. Gib unter **Titel** bis zu 100 Zeichen ein, etwa „Design, Team Apollo“, und unter **Telefon** eine Nummer mit bis zu 40 Zeichen.
3. Wähle **Speichern**.

![Das Profil in einem Space mit den Feldern für Anzeigename, Titel und Telefon](../../../../assets/screenshots/de/account/profile-in-space.webp)

Beides gilt nur in diesem Space, und niemand kann es für dich ausfüllen. Nacho prüft die Telefonnummer nicht und ruft sie nicht an. Verlässt du den Space, wird beides entfernt.

## Deine Ortszeit verbergen

Deine Ortszeit ergibt sich aus der Zeitzone in deinem [Profil](./profile.md). Willst du sie für dich behalten, öffne dein Profil, schalte unter **Was andere sehen** den Schalter **Anderen meine Ortszeit zeigen** aus und wähle **Speichern**. Das gilt in allen deinen Spaces, und niemand erfährt mehr deine Zeitzone.

## Wer was sieht

- Mitglieder eines Space sehen voneinander die ganze Karte.
- [Gäste](../space/guests.md) sehen die Karten der Personen in ihren Channels, ohne E-Mail-Adresse und Telefonnummer.
- Personen eines anderen Space in einem [geteilten Channel](../channels/shared-channels.md) sehen nur deinen Namen, dein Bild und den Namen deines Space.
- [Bots](../integrations/overview.md) sehen deinen Titel, aber weder deine E-Mail-Adresse noch deine Telefonnummer oder Zeitzone.
- Heißt dein Account anders als du in diesem Space, sehen alle beide Namen, die deine Karte sehen, auch Gäste und Bots. Personen eines anderen Space sehen nur den Namen, den du hier hast.
- Niemand sieht auf der Karte, welchen anderen Spaces du angehörst.
