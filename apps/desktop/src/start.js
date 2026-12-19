// The first-run screen of the desktop client (docs/specification.md 3.16): the installations the app knows, a field for
// another one, and the wait for the sign-in in the browser. The app does the work (src-tauri/src/commands.rs); this page
// only shows its state.

const TEXTS = {
  de: {
    known: "Deine Installationen",
    add: "Installation hinzufügen",
    address: "Adresse",
    hint: "Die Adresse, unter der du Nacho im Browser nutzt.",
    connect: "Verbinden",
    checking: "Wird geprüft …",
    open: (host) => `${host} öffnen`,
    forget: (host) => `${host} entfernen`,
    offered: (host) => `Ein Link führt zu ${host}. Diese App kennt die Installation noch nicht.`,
    waitingTitle: "Weiter im Browser",
    waiting: (host, register) =>
      register
        ? `Lege in deinem Browser dein Konto bei ${host} an und bestätige dort, dass sich die App anmelden darf. Danach geht es hier weiter.`
        : `Melde dich in deinem Browser bei ${host} an und bestätige dort, dass sich die App anmelden darf. Danach geht es hier weiter.`,
    failed: "Die App konnte die Anmeldung nicht übernehmen. Öffne den Browser erneut und bestätige noch einmal.",
    browser: "Browser erneut öffnen",
    cancel: "Abbrechen",
    errors: {
      empty: "Gib die Adresse ein.",
      invalid: "Das ist keine Adresse.",
      "not-https": "Nacho verbindet sich nur über HTTPS.",
      unreachable: "Keine Antwort von dieser Adresse. Prüfe sie und deine Verbindung.",
      "not-nacho": "Unter dieser Adresse läuft kein Nacho.",
      outdated:
        "Diese Installation ist zu alt für die App. Bitte die Leute, die sie betreiben, Nacho zu aktualisieren.",
    },
  },
  en: {
    known: "Your installations",
    add: "Add an installation",
    address: "Address",
    hint: "The address at which you use Nacho in the browser.",
    connect: "Connect",
    checking: "Checking…",
    open: (host) => `Open ${host}`,
    forget: (host) => `Remove ${host}`,
    offered: (host) => `A link leads to ${host}. This app does not know the installation yet.`,
    waitingTitle: "Continue in your browser",
    waiting: (host, register) =>
      register
        ? `Create your account at ${host} in your browser and confirm there that the app may sign in. The app takes over afterwards.`
        : `Sign in at ${host} in your browser and confirm there that the app may sign in. The app takes over afterwards.`,
    failed: "The app could not take over the sign-in. Open the browser again and confirm once more.",
    browser: "Open the browser again",
    cancel: "Cancel",
    errors: {
      empty: "Enter the address.",
      invalid: "That is not an address.",
      "not-https": "Nacho connects over HTTPS only.",
      unreachable: "No answer from this address. Check it and your connection.",
      "not-nacho": "There is no Nacho at this address.",
      outdated: "This installation is too old for the app. Ask the people who run it to update Nacho.",
    },
  },
};

const language = navigator.languages.map((tag) => tag.slice(0, 2).toLowerCase()).find((tag) => tag in TEXTS) ?? "en";
const t = TEXTS[language];
document.documentElement.lang = language;
for (const element of document.querySelectorAll("[data-text]")) {
  element.textContent = t[element.dataset.text];
}

const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
const $ = (id) => document.getElementById(id);

const form = $("add");
const input = $("address");
const error = $("address-error");
const connect = $("connect");
// The address an offer from a link filled in, as long as the person has not typed over it.
let filledIn = "";

function showError(code) {
  error.textContent = t.errors[code] ?? t.errors.unreachable;
  error.hidden = false;
  input.setAttribute("aria-invalid", "true");
  input.focus();
}

function clearError() {
  error.hidden = true;
  input.removeAttribute("aria-invalid");
}

function entry(installation) {
  const item = document.createElement("li");
  item.className = "entry";
  const open = document.createElement("button");
  open.type = "button";
  open.className = "button open";
  open.textContent = installation.host;
  open.setAttribute("aria-label", t.open(installation.host));
  open.addEventListener("click", () => invoke("start_open", { origin: installation.origin }));
  const forget = document.createElement("button");
  forget.type = "button";
  forget.className = "button forget";
  forget.textContent = "×";
  forget.setAttribute("aria-label", t.forget(installation.host));
  forget.title = t.forget(installation.host);
  forget.addEventListener("click", async () => {
    await invoke("start_forget", { origin: installation.origin });
    await refresh();
  });
  item.append(open, forget);
  return item;
}

function render(state) {
  $("waiting").hidden = state.waiting === null;
  $("choose").hidden = state.waiting !== null;
  if (state.waiting !== null) {
    $("waiting-text").textContent = t.waiting(state.waiting.host, state.waiting.register);
    $("waiting-error").hidden = !state.waiting.failed;
    $("waiting-error").textContent = state.waiting.failed ? t.failed : "";
    $("browser").focus();
    return;
  }
  $("known").hidden = state.installations.length === 0;
  $("installations").replaceChildren(...state.installations.map(entry));
  const offered = $("offered");
  offered.hidden = state.offered === null;
  if (state.offered !== null) {
    offered.textContent = t.offered(state.offered);
    // Not while an address is being checked: its answer belongs under it.
    const free = !connect.disabled && (input.value === "" || input.value === filledIn);
    if (free && input.value !== state.offered) {
      clearError();
      input.value = state.offered;
      filledIn = state.offered;
    }
  } else if (!connect.disabled && filledIn !== "" && input.value === filledIn) {
    // The person went on with another installation: what the offer filled in goes with it, and so does its error.
    clearError();
    input.value = "";
    filledIn = "";
  }
}

async function refresh() {
  render(await invoke("start_state"));
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError();
  const address = input.value.trim();
  if (address === "") {
    showError("empty");
    return;
  }
  connect.disabled = true;
  connect.textContent = t.checking;
  try {
    await invoke("start_add", { address });
    input.value = "";
    filledIn = "";
  } catch (code) {
    showError(typeof code === "string" ? code : "unreachable");
  } finally {
    connect.disabled = false;
    connect.textContent = t.connect;
  }
});
input.addEventListener("input", clearError);
// The app may have started the sign-in anew (its hour had run out): the screen shows what it waits for now.
$("browser").addEventListener("click", async () => {
  await invoke("start_browser");
  await refresh();
});
$("cancel").addEventListener("click", async () => {
  await invoke("start_cancel");
  await refresh();
});

// The app calls this when its state changes while the screen is open (src-tauri/src/shell.rs, open_start).
window.nachoStart = { refresh };
void refresh();
