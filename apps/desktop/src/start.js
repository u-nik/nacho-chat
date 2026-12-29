// The first-run screen of the desktop client (docs/specification.md 3.16): the installations the app knows, a field for
// another one, and the wait for the sign-in in the browser. The app does the work (src-tauri/src/commands.rs); this page
// only shows its state.

import { matchLanguage } from "./language.js";

// The app hands over the languages of the system and the texts of every language it has, complete with the English ones
// where a language lacks some (src-tauri/src/texts.rs, start_script). They are in messages/, under `start`.
const texts = window.nachoTexts;
const language = matchLanguage(Object.keys(texts), window.nachoLanguages) ?? "en";
const t = texts[language];
// The app's codes for what is wrong with an address (src-tauri/src/commands.rs, start_add).
const ERRORS = {
  empty: t.errors.empty,
  invalid: t.errors.invalid,
  "not-https": t.errors.notHttps,
  unreachable: t.errors.unreachable,
  "not-nacho": t.errors.notNacho,
  outdated: t.errors.outdated,
  "same-host": t.errors.sameHost,
};
document.documentElement.lang = language;
for (const element of document.querySelectorAll("[data-text]")) {
  element.textContent = t[element.dataset.text];
}

// A text about one installation, which it names where it has {host}.
const about = (text, host) => text.replaceAll("{host}", () => host);
const invoke = (command, args) => window.__TAURI_INTERNALS__.invoke(command, args);
const $ = (id) => document.getElementById(id);

const form = $("add");
const input = $("address");
const error = $("address-error");
const connect = $("connect");
const knownError = $("known-error");
// The address an offer from a link filled in, as long as the person has not typed over it.
let filledIn = "";
// While the app checks an address, the installations wait: the answer decides what opens.
let checking = false;

function showError(code) {
  error.textContent = ERRORS[code] ?? ERRORS.unreachable;
  error.hidden = false;
  input.setAttribute("aria-invalid", "true");
  input.focus();
}

function clearError() {
  error.hidden = true;
  input.removeAttribute("aria-invalid");
}

function entries() {
  return [...$("installations").children];
}

function entry(installation) {
  const item = document.createElement("li");
  item.className = "entry";
  item.dataset.origin = installation.origin;
  const open = document.createElement("button");
  open.type = "button";
  open.className = "button open";
  open.textContent = installation.host;
  open.disabled = checking;
  open.setAttribute("aria-label", about(t.open, installation.host));
  open.addEventListener("click", () => invoke("start_open", { origin: installation.origin }));
  const forget = document.createElement("button");
  forget.type = "button";
  forget.className = "button forget";
  forget.textContent = "×";
  forget.disabled = checking;
  forget.setAttribute("aria-label", about(t.forget, installation.host));
  forget.title = about(t.forget, installation.host);
  forget.addEventListener("click", async () => {
    let failed = false;
    try {
      await invoke("start_forget", { origin: installation.origin });
    } catch {
      failed = true;
    }
    await refresh();
    // After the list is drawn anew, which takes the message of an earlier attempt away.
    if (failed) {
      knownError.textContent = about(t.forgetFailed, installation.host);
      knownError.hidden = false;
    }
  });
  item.append(open, forget);
  return item;
}

// Where the focus was in the list, so that it stays there when the list is drawn anew: on the same button of the same
// installation, or, if that one is gone, on the one now in its place.
function focusInList() {
  const focused = document.activeElement;
  const item = focused?.closest?.(".entry");
  if (!item) {
    return null;
  }
  return { origin: item.dataset.origin, forget: focused.classList.contains("forget"), index: entries().indexOf(item) };
}

function restoreFocus(spot) {
  const items = entries();
  const same = items.find((item) => item.dataset.origin === spot.origin);
  if (same) {
    same.querySelector(spot.forget ? ".forget" : ".open").focus();
    return;
  }
  const next = items[Math.min(spot.index, items.length - 1)];
  (next?.querySelector(".open") ?? input).focus();
}

function render(state) {
  const spot = focusInList();
  const wasWaiting = !$("waiting").hidden;
  // A failed removal is told once, under the list as it was: whatever happens next (the screen shown again after an
  // installation was open, a sign-in, another removal) draws the list without it.
  knownError.hidden = true;
  $("waiting").hidden = state.waiting === null;
  $("choose").hidden = state.waiting !== null;
  if (state.waiting !== null) {
    $("waiting-text").textContent = about(
      state.waiting.register ? t.waitingRegister : t.waitingSignIn,
      state.waiting.host,
    );
    $("waiting-error").hidden = !state.waiting.failed;
    $("waiting-error").textContent = state.waiting.failed ? t.failed : "";
    $("browser").focus();
    return;
  }
  $("known").hidden = state.installations.length === 0;
  $("installations").replaceChildren(...state.installations.map(entry));
  if (spot !== null) {
    restoreFocus(spot);
  } else if (wasWaiting) {
    // The waiting screen went with the focused button (Cancel): the list takes over.
    (entries()[0]?.querySelector(".open") ?? input).focus();
  }
  const offered = $("offered");
  offered.hidden = state.offered === null;
  if (state.offered !== null) {
    offered.textContent = about(t.offered, state.offered);
    // Not while an address is being checked: its answer belongs under it.
    const free = !checking && (input.value === "" || input.value === filledIn);
    if (free && input.value !== state.offered) {
      clearError();
      input.value = state.offered;
      filledIn = state.offered;
    }
  } else if (!checking && filledIn !== "" && input.value === filledIn) {
    // The person went on with another installation: what the offer filled in goes with it, and so does its error.
    clearError();
    input.value = "";
    filledIn = "";
  }
}

// The field stays focusable while it waits: read-only, not disabled.
function setChecking(value) {
  checking = value;
  input.readOnly = value;
  connect.disabled = value;
  connect.textContent = value ? t.checking : t.connect;
  for (const button of $("installations").querySelectorAll("button")) {
    button.disabled = value;
  }
}

async function refresh() {
  render(await invoke("start_state"));
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (checking) {
    return;
  }
  clearError();
  const address = input.value.trim();
  if (address === "") {
    showError("empty");
    return;
  }
  setChecking(true);
  try {
    await invoke("start_add", { address });
    input.value = "";
    filledIn = "";
  } catch (code) {
    showError(typeof code === "string" ? code : "unreachable");
  } finally {
    setChecking(false);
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
