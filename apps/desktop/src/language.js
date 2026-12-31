// Which of the app's languages the first-run screen speaks. The menu does the same (src-tauri/src/texts.rs), as do the web
// client and the server, against the same examples (apps/server/internal/locale/testdata/languages.json).

// A language with the script and the region that its name leaves open; undefined for what names none.
function readAs(name) {
  try {
    const tag = new Intl.Locale(name);
    // V8 has no language for the undetermined one, others name it.
    if (!tag.language || tag.language === "und") {
      return undefined;
    }
    return tag.maximize();
  } catch {
    return undefined;
  }
}

// The first wish for a language that is offered, by its BCP 47 name: one that is written the same way (zh-TW reads
// zh-Hant, not zh-Hans), and among several that of the same region first.
export function matchLanguage(offered, wanted) {
  for (const wish of wanted) {
    const reads = readAs(wish);
    const readable = offered.filter((name) => {
      const written = readAs(name);
      return written && written.language === reads?.language && written.script === reads.script;
    });
    if (readable.length > 0) {
      return readable.find((name) => readAs(name).region === reads.region) ?? readable[0];
    }
  }
  return undefined;
}
