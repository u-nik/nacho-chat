---
title: Deine Daten und das Löschen deines Accounts
description: Wie du alles herunterlädst, was Nacho über dich speichert, wie du deinen Account löschst und was danach in den Spaces bleibt.
---

## Deine Daten herunterladen

Öffne dein Profil, geh zu **Deine Daten** und wähle **Daten herunterladen**. Du bekommst eine JSON-Datei mit

- deinem Profil, deinem Bild und deinen Einstellungen,
- deinen laufenden Sitzungen, den Zeitpunkten, zu denen du dich in den letzten 90 Tagen in einem Browser mit deinem Passwort angemeldet hast (nicht, welcher es war), und den Browsern, die Web Push empfangen,
- den Namen deiner Passkeys und den Anbietern, die du verbunden hast,
- den Anwendungen, die du verbunden hast,
- für jeden Space, dem du angehörst: deiner Mitgliedschaft, dem Titel und der Telefonnummer auf deiner [Profilkarte](./profile-card.md) und deinem [Status](./status.md) dort, deinen Unterhaltungen, dem, was du geschrieben hast, mit dem Text einer [selbstlöschenden Nachricht](../messages/self-deleting.md) nur, solange es sie gibt, dem, was in deinen Nachrichten stand, [bevor du sie bearbeitet hast](../messages/write.md#einen-früheren-text-zurückholen), dazu, welche selbstlöschenden Nachrichten du wann geöffnet hast, den Angaben zu deinen Dateien, deinen Reaktionen, [Bestätigungen](../messages/priority.md) und angehefteten Nachrichten, den Links, die du hinzugefügt hast, deinen geplanten Nachrichten, deinen Entwürfen, deinen Schlüsselwörtern und dazu, welche Nachrichten du gespeichert und bis wohin du [deine Direktnachrichten gesehen](./profile.md#für-dich-behalten-was-du-gesehen-hast) hast.

Nicht enthalten sind Nachrichten anderer, auch wenn du sie [weitergeleitet](../messages/forward.md) hast, Passwörter und Spaces, die du verlassen hast. Auch die Dateien selbst sind nicht dabei, nur ihre Angaben.

## Deinen Account löschen

1. Öffne dein Profil und geh zu **Account löschen**.
2. Wähle **Account löschen …**.
3. Gib zur Bestätigung deine E-Mail-Adresse ein und wähle **Account löschen**.

Du wirst sofort auf allen Geräten abgemeldet. Innerhalb weniger Minuten sind deine Anmeldung, dein Profil und deine Mitgliedschaften weg. Das lässt sich nicht rückgängig machen.

Bist du der einzige Owner eines Space, nennt Nacho ihn vorher. Mach dort jemand anderen zum Owner oder [lösche den Space](../space/export-and-deletion.md#einen-space-löschen).

## Was bleibt

Deine Nachrichten und Dateien bleiben in den Spaces, damit Unterhaltungen lesbar bleiben; hat ein Space eine [Frist für seine Nachrichten](../space/retention.md), bis diese vorbei ist. Statt deines Namens steht dort **Gelöschter Nutzer**. Was in einer Nachricht stand, bevor du sie bearbeitet hast, wird mit deinem Account gelöscht. Willst du einzelne Nachrichten entfernen, lösche sie, bevor du deinen Account löschst. Ein privater Channel, in dem ohne dich niemand mehr ist, wird mit allem darin gelöscht, ebenso in jedem Space dein [Chat mit dir selbst](../channels/direct-messages.md#dein-chat-mit-dir-selbst).

Mit derselben Adresse kannst du dich später neu registrieren, als neuer Account ohne Spaces.

## Was andere über dich sehen

- Mitglieder eines Space sehen deinen Namen, dein Bild, deine Rolle, deine E-Mail-Adresse, ob du online bist und den [Status](./status.md), den du gesetzt hast, und auf deiner [Profilkarte](./profile-card.md) auch den Titel und die Telefonnummer, die du eingetragen hast, und deine Ortszeit, wenn du sie nicht verbirgst. Gäste sehen weder deine E-Mail-Adresse noch deine Telefonnummer.
- In einer Direktnachricht sehen die anderen, [welche ihrer Nachrichten du gesehen hast](../channels/direct-messages.md#sehen-wer-deine-nachricht-gesehen-hat), aber nicht, wann. Du kannst [das ausschalten](./profile.md#für-dich-behalten-was-du-gesehen-hast).
- Niemand sieht, welchen anderen Spaces du angehörst, außer in [geteilten Channels](../channels/shared-channels.md).
- Owner und Admins können keine Direktnachrichten und privaten Channels lesen, denen sie nicht angehören. Ausnahme ist eine Unterhaltung, zu der ein Bot gehört: Wer [Bots verwaltet](../integrations/overview.md#wer-sie-einrichten-darf), kann lesen, was der Bot liest.
- Eine [Anwendung, die jemand verbunden hat](../integrations/ai-assistants.md), liest, was diese Person lesen kann, und ihr Anbieter erhält es.
