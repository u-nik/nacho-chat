---
title: Kollegen über eure Domain beitreten lassen
description: Wie Owner eine Domain nachweisen, damit alle mit einer E-Mail-Adresse darunter dem Space ohne Einladung beitreten können.
---

Hat euer Team Adressen unter einer eigenen Domain, etwa `example.com`, musst du nicht alle einzeln einladen. Weise einmal nach, dass die Domain euch gehört. Von da an finden alle mit einer bestätigten Adresse darunter den Space in Nacho und treten ihm mit einem Klick bei.

Nur Owner sehen und ändern die Domains eines Space. Außerdem brauchst du jemanden, der das DNS der Domain ändern kann, meist wer sich um eure Website oder eure E-Mail kümmert.

![Der Abschnitt „Domains“ der Einstellungen mit einer nachgewiesenen Domain und einer, die noch nicht nachgewiesen ist, jeweils mit ihrem Eintrag](../../../../assets/screenshots/de/space/domains.webp)

## Eine Domain hinzufügen und nachweisen

1. Öffne die **Einstellungen** des Space und geh zu **Domains**.
2. Wähle **Domain hinzufügen** und gib ein, was in euren Adressen hinter dem @ steht.
3. Kopiere **Name** und **Wert** und trage beides im DNS der Domain als Eintrag vom Typ TXT ein. Manche Anbieter hängen die Domain selbst an den Namen an: Dann gib nur `_nacho-verification` ein.
4. Komm zurück und wähle **Prüfen**. Wird der Eintrag nicht gefunden, warte eine Weile: Bis ein neuer Eintrag überall sichtbar ist, können Stunden vergehen.

Sobald die Domain **Nachgewiesen** ist, wird der Space allen mit einer Adresse darunter sofort angeboten.

:::note
Lass den Eintrag im DNS stehen. Nacho sucht ihn jeden Tag.
:::

## Was deine Kollegen sehen

Wer einen Account mit einer Adresse unter der Domain hat, findet den Space unter **Offene Einladungen** in der Space-Leiste und auf der Startseite und wählt **Beitreten**. Wer noch keinen Account hat, legt zuerst einen an. Vor dem Beitritt sind nur Name und Icon des Space zu sehen, und niemand wird ohne eigenen Klick hinzugefügt.

Alle kommen als Mitglieder in die Standard-Channels, wie über einen Einladungslink.

## Wer so nicht beitreten kann

- Wer den Space verlassen hat oder entfernt wurde. Dafür braucht es eine [neue Einladung](./invitations.md#jemanden-zurückholen).
- Deaktivierte Mitglieder und [Gäste](./guests.md). Sie bleiben, was sie sind.
- Adressen unter einer Subdomain: `example.com` gilt nicht für `anna@team.example.com`. Füge die Subdomain als eigene Domain hinzu.
- Alle anderen. Sie erfahren nicht, dass es den Space gibt.

:::caution
Wenn du jemanden deaktivierst oder entfernst, endet der Zugang, aber die Person ist nicht für immer ausgeschlossen. Mit einem neuen Account unter der Domain, etwa nachdem sie den alten gelöscht hat, gilt sie als neue Person und bekommt den Space wieder angeboten. Lass deshalb zuerst ihr Postfach schließen und entferne sie danach: Dann kann sie dort keine Adresse mehr bestätigen. Wer das schon vorher getan hat und noch nicht beigetreten ist, bekommt den Space angeboten, bis du die Domain entfernst.
:::

Domains öffentlicher Mail-Anbieter, etwa `gmail.com`, lassen sich nicht hinzufügen: Dort bekommt jeder eine Adresse.

Der Schalter **Einladungslinks erlauben** spielt hier keine Rolle. Schränkt eure Installation ein, wer sich registrieren darf, gilt das weiterhin.

## Wenn der Eintrag fehlt

Findet Nacho den Eintrag nicht mehr, steht bei der Domain **Eintrag fehlt** und der Tag, an dem sie abläuft, sieben Tage später. Stell den Eintrag bis dahin wieder her, dann passiert nichts weiter.

Danach ist die Domain **Abgelaufen**: Sie lässt niemanden mehr herein, und alle Owner bekommen eine E-Mail. Wer beigetreten ist, bleibt Mitglied. Um sie wieder zu öffnen, stell den Eintrag wieder her und wähle **Prüfen**.

Antwortet das DNS nicht, zählt das nicht als fehlender Eintrag. Die Domain lässt weiterhin Leute herein. Hat Nacho den Eintrag zuletzt vor mehr als zwei Tagen gefunden, steht das bei der Domain: Frag dann, wer sich um das DNS kümmert.

## Eine Domain entfernen

Wähle **Entfernen** neben der Domain. Dann kann niemand mehr über sie beitreten; wer beigetreten ist, bleibt Mitglied. Den Eintrag kannst du danach aus dem DNS nehmen. Fügst du die Domain später wieder hinzu, bekommst du einen neuen Eintrag.

Wer eure Firma verlässt oder eine andere Adresse bekommt, bleibt im Space, bis du die Person [entfernst](./members-and-roles.md).

## Grenzen

- 10 Domains je Space.
- Mehrere Spaces können dieselbe Domain nutzen, jeder mit einem eigenen Eintrag.

Das [Audit-Protokoll](./audit-log.md) zeigt, wer eine Domain hinzugefügt, nachgewiesen und entfernt hat und wer über sie beigetreten ist.
