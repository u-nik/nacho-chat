// Registration captcha: loads the ALTCHA widget (added when the image is built, see Dockerfile) and gives it
// the German texts in Nacho's form of address. The widget ships the English ones. In both languages a checked box
// keeps its label, its check mark says the rest, and the footer names ALTCHA as plain text, without a link.
import "./altcha.min.js";

const altcha = globalThis.$altcha;
const label = "Ich bin kein Roboter";

altcha?.i18n.set("de", {
  ariaLinkLabel: "ALTCHA (offizielle Website)",
  enterCode: "Code eingeben",
  enterCodeAria: "Gib den Code ein, den du hörst. Die Leertaste spielt ihn ab.",
  error: "Die Prüfung ist fehlgeschlagen. Versuch es später noch einmal.",
  expired: "Die Prüfung ist abgelaufen. Versuch es noch einmal.",
  footer: "Geschützt durch ALTCHA",
  getAudioChallenge: "Code vorlesen lassen",
  label,
  loading: "Lädt …",
  reload: "Neu laden",
  verify: "Prüfen",
  verificationRequired: "Bitte warte, bis die Prüfung fertig ist.",
  verified: label,
  verifying: "Wird geprüft …",
  waitAlert: "Die Prüfung läuft noch, einen Moment bitte.",
  cancel: "Abbrechen",
  enterCodeFromImage: "Gib den Code aus dem Bild ein, um fortzufahren.",
});

const english = altcha?.i18n.get("en");
if (english !== undefined) {
  altcha.i18n.set("en", { ...english, footer: "Protected by ALTCHA", verified: english.label });
}
