---
title: Anmeldung und Sicherheit
description: Wie du E-Mail-Adresse und Passwort änderst, deinen Account mit Einmalcodes oder Passkeys schützt, Wiederherstellungscodes aufbewahrst und einen Anbieter wie Google oder Microsoft verbindest.
---

Alles zu deiner Anmeldung steht in deinem Profil unter **Anmeldung und Sicherheit**. Die meisten Änderungen fragen nach deinem aktuellen Passwort.

![Der Abschnitt Anmeldung und Sicherheit mit E-Mail-Adresse, Passwort, Einmalcodes, Passkeys und Anbietern](../../../../assets/screenshots/de/account/security.webp)

## Die E-Mail-Adresse ändern

1. Wähle **Adresse ändern** und gib die neue Adresse ein.
2. Wähle **Link schicken**.
3. Öffne die E-Mail an der neuen Adresse und bestätige sie innerhalb von 30 Minuten.

Bis dahin bleibt die alte Adresse gültig.

## Das Passwort ändern

Wähle **Passwort ändern**, gib das aktuelle und das neue Passwort ein (mindestens 10 Zeichen, kein häufiges) und wähle **Passwort speichern**. Deine Sitzungen auf anderen Geräten enden, und [verbundene Anwendungen](../integrations/ai-assistants.md) verlieren ihren Zugriff.

Kennst du das aktuelle nicht mehr: [Passwort vergessen](../start/account.md#passwort-vergessen).

## Einmalcodes

Mit Einmalcodes fragt die Anmeldung nach dem Passwort noch nach einem sechsstelligen Code aus einer App auf deinem Telefon. Ein gestohlenes Passwort allein nützt dann nichts.

1. Installiere eine Authenticator-App oder nimm einen Passwortmanager, der solche Codes erzeugt.
2. Wähle **Einrichten** neben **Einmalcodes**.
3. Scanne den QR-Code mit der App oder gib den Schlüssel von Hand ein.
4. Gib den **Code aus der App** ein und wähle **Einschalten**.
5. Sichere die [Wiederherstellungscodes](#wiederherstellungscodes).

**Ausschalten** beendet den Schutz, außer du hast einen Passkey: Dann fragt die Anmeldung nach ihm.

## Passkeys

Ein Passkey ist der andere Weg, deinen Account zu schützen: Nach dem Passwort bestätigst du mit Fingerabdruck, Gesicht, PIN oder einem Sicherheitsschlüssel. Er funktioniert nur unter der Adresse deiner Installation; eine gefälschte Anmeldeseite hat also nichts von ihm.

1. Wähle **Passkey hinzufügen** neben **Passkeys**.
2. Gib unter **Name** an, wie er heißen soll, zum Beispiel wie das Gerät, gib dein Passwort ein und wähle **Weiter**.
3. Bestätige im Fenster, das dein Browser öffnet.
4. Ist das der erste Schutz deines Accounts, sichere die [Wiederherstellungscodes](#wiederherstellungscodes).

Du kannst bis zu 20 Passkeys hinzufügen, im Browser und nicht in der Desktop-App. Nutzt du beides, wählst du bei jeder Anmeldung zwischen einem Passkey und einem Einmalcode. Das Passwort ersetzt ein Passkey nicht.

**Entfernen** neben einem Passkey beendet ihn für Nacho. Auf deinem Gerät bleibt er, bis du ihn dort löschst.

## Wiederherstellungscodes

Mit deinem ersten Passkey und jedes Mal, wenn du Einmalcodes einrichtest, bekommst du zehn Wiederherstellungscodes. Ein neuer Satz macht die Codes ungültig, die du vorher hattest. Jeder gilt ein einziges Mal und ersetzt die App oder den Passkey, wenn du dein Gerät verlierst.

:::note
Die Wiederherstellungscodes werden nur einmal angezeigt. Sichere sie mit **Kopieren** oder **Herunterladen**, an einem anderen Ort als auf diesem Gerät. Sind Gerät und Codes weg, können nur noch die Administratoren deiner Installation helfen.
:::

Die Zeile **Wiederherstellungscodes** sagt, wie viele übrig sind. **Neue Codes** ersetzt alle alten.

## Einen Anbieter verbinden

Bietet deine Installation Anbieter wie Google oder Microsoft an, wähle neben einem **Verbinden**. Danach kannst du dich auch darüber anmelden. **Trennen** beendet das wieder und damit auch den Zugriff der Anwendungen, die du in einer solchen Anmeldung erlaubt hast. Ein Weg zur Anmeldung muss immer bleiben.

Die Anmeldung über einen Anbieter fragt weder nach einem Einmalcode noch nach einem Passkey von Nacho; schütze auch den Account dort.

Verbinden geht im Browser, nicht in der Desktop-App.

## Wenn du vermutest, dass jemand Zugriff hat

1. Ändere dein Passwort. Das beendet alle anderen Sitzungen und den Zugriff verbundener Anwendungen.
2. Schalte Einmalcodes ein oder füge einen Passkey hinzu. Entferne Passkeys, die du nicht kennst.
3. Prüfe die verbundenen Anbieter und trenne, was du nicht kennst.
4. Sag den Ownern deiner Spaces Bescheid.
