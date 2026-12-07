// Registration captcha: loads the ALTCHA widget (added when the image is built, see Dockerfile) and gives it
// the German texts in Nacho's form of address. The widget ships the English ones.
import "./altcha.min.js";

globalThis.$altcha?.i18n.set("de", {
  ariaLinkLabel: "ALTCHA (offizielle Website)",
  enterCode: "Code eingeben",
  enterCodeAria: "Gib den Code ein, den du hörst. Die Leertaste spielt ihn ab.",
  error: "Die Prüfung ist fehlgeschlagen. Versuch es später noch einmal.",
  expired: "Die Prüfung ist abgelaufen. Versuch es noch einmal.",
  footer:
    'Geschützt durch <a href="https://altcha.org/" tabindex="-1" target="_blank" rel="noreferrer" aria-label="ALTCHA (offizielle Website)">ALTCHA</a>',
  getAudioChallenge: "Code vorlesen lassen",
  label: "Ich bin kein Roboter",
  loading: "Lädt …",
  reload: "Neu laden",
  verify: "Prüfen",
  verificationRequired: "Bitte warte, bis die Prüfung fertig ist.",
  verified: "Geprüft",
  verifying: "Wird geprüft …",
  waitAlert: "Die Prüfung läuft noch, einen Moment bitte.",
  cancel: "Abbrechen",
  enterCodeFromImage: "Gib den Code aus dem Bild ein, um fortzufahren.",
});
