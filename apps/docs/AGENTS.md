# AGENTS.md of the user documentation

Rules for `apps/docs/`, in addition to the [AGENTS.md](../../AGENTS.md) of the repository. This is the documentation for
the people who use Nacho, and in the section "Installation" for those who run it, published at
<https://u-nik.github.io/nacho-chat/>. What is built and why stays in `docs/specification.md`.

## Commands

| Command | Effect |
|---|---|
| `task docs:dev` | The site with hot reload |
| `task docs:check` | Formatting, types, both languages alike, labels as in the web client, build, every link; part of `task check` |
| `task docs:screenshots` | Takes the screenshots from the local cluster (`task up`), in both languages |

## Structure

- `src/structure.ts` names every page and its order. A page that is not in it fails the build.
- `src/content/docs/<language>/<section>/<page>.md` is a page. The file has the same English name in every language, so
  that one address leads to the other.
- `src/assets/screenshots/<language>/<section>/<name>.webp` are the pictures; nobody edits them by hand.
- `src/lib/` and `src/pages/` make what agents read of the same Markdown: every page as `.md`, `llms.txt`, and
  `llms-full.txt` per language.
- `scripts/check-content.ts` compares the languages and the labels, `scripts/check-site.ts` the links of the built site.

## Writing

- One page, one subject. It stands on its own: somebody arrives from a search and reads only this page.
- Order: what it is in one or two sentences, who may use it, numbered steps, limits, related pages.
- The site describes `main`, which may be ahead of the installation somebody uses.
- Say what somebody does and sees, not how it is built. No version numbers, no history, nothing that is only planned.
- Short sentences, active voice, everyday words. German addresses the reader with "du". English writes "space" in lower
  case.
- **Bold is only for labels of the interface**, spelled as in `apps/web/src/messages/<language>.json`. The check looks
  each of them up. A text the system or the browser shows stands in quotation marks.
- Keys stand in `<kbd>`; `Mod` is explained on the first page. German names them as on the keyboard (`Umschalt`,
  `Leertaste`).
- Limits come from `x-limits` in `apps/server/openapi/openapi.yaml` and from the specification. A new or changed limit
  also goes into `reference/limits.md`, a changed right into `reference/permissions.md`.
- Links between pages are relative links to the file (`../messages/threads.md#follow-a-thread`); the build turns them
  into addresses. A heading that changes breaks the links to it, and the build says so. Links to other sites, such as
  those to files on GitHub, are not checked, and neither are those from the chart and its scripts to the pages of the
  section "Installation" (`git grep nacho-chat/en/installation`).
- A `title` or `description` with ` #` or `: ` in it stands in quotation marks: YAML ends the
  text at the first and refuses the second.
- The section "Installation" is for administrators with a server or a cluster and little time: the simple way first, one
  step after the other, with commands that can be copied and were tried. What a setting does in detail stays in the
  comments of `.infra/values.yaml`. `task test:compose` installs, backs up and restores as the pages for Docker Compose
  say; a change of these steps goes into `dev/scripts/compose-test.sh` as well. It does not try the downloads, the file
  permissions and the update.
- Examples use `https://chat.example.com` and other addresses under `example.com`. Never a real address, name or key.

## Languages

English and German always change together: the same pages, the same pictures in the same order, the same levels of
headings. German is written, not translated word by word.

A further language needs

- the web client in that language: the check looks for the labels in `apps/web/src/messages/<language>.json`,
- an entry in `LOCALES` and `LANGUAGES` in `src/lib/site.ts`, which the site, `llms.txt` and the checks read, and the
  labels of the sections in `src/structure.ts`,
- a folder with every page under `src/content/docs/`, and
- for the pictures, what people write in `tests/e2e/docs/content.ts` and its locale in
  `tests/e2e/playwright.docs.config.ts`.

## Screenshots

`tests/e2e/docs/` fills a new Space with invented people and messages and photographs it. Take the pictures of a page
again when what they show has changed, and look at each one before committing it.

```sh
task docs:screenshots                                             # everything, in new Spaces
task docs:screenshots -- --no-deps --project en -g "space/emoji"  # one picture, in the Space of the last run
```

- A new picture is a test in `screenshots.ts`; it appears in both languages.
- Every picture has a text that says what is to be seen, for people who do not see it and for agents.
- For a change in the web client that is not deployed, run `task web` and name its address:
  `task DOCS_ORIGIN=https://app.nacho.localhost:5173 docs:screenshots`.

## Design

`src/styles/theme.css` takes the colors of the website and little more: content comes first. The pixel font is for the
name in the header alone. Both light and dark have to be readable; contrast at least 4.5:1 for text.
The pages load nothing from third parties and set no cookies; the search runs in the browser.
