import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

// Keycloak serves the sign-in pages and cannot load globals.css, so their theme repeats the tokens as fixed values
// (docs/specification.md 5.3, DESIGN.md). Each value names its source token in a comment; this test holds them to
// globals.css, so that a token changed here does not leave the sign-in pages behind.
const globals = readFileSync(new URL("../../src/globals.css", import.meta.url), "utf8");
const themeDir = new URL("../../../keycloak/themes/nacho/login/resources/", import.meta.url);
const theme = readFileSync(new URL("css/nacho.css", themeDir), "utf8");

// The tokens the theme repeats, in light and dark.
const REPEATED = [
  "background",
  "surface",
  "surface-raised",
  "foreground",
  "muted",
  "border",
  "control",
  "accent",
  "accent-hover",
  "accent-foreground",
  "danger",
  "focus",
  "tint-amber",
  "avatar-1",
  "avatar-2",
];

const colors = { light: {}, dark: {} };
for (const [, name, light, dark] of globals.matchAll(
  /^\s*--([a-z0-9-]+): light-dark\((oklch\([^)]*\)), (oklch\([^)]*\))\);$/gm,
)) {
  colors.light[name] = light;
  colors.dark[name] = dark;
}
const plain = {};
for (const [, name, value] of globals.matchAll(/^\s*--([a-z0-9-]+): (?!light-dark\()(.+);$/gm)) {
  plain[name] = value;
}

function block(selector) {
  const start = theme.indexOf(`\n${selector} {\n`);
  assert.ok(start >= 0, `nacho.css has no block ${selector}`);
  const body = theme.slice(start, theme.indexOf("\n}\n", start));
  const entries = {};
  for (const [, name, value, source] of body.matchAll(/^\s*--nacho-([a-z0-9-]+): (.+); \/\* --([a-z0-9-]+) \*\/$/gm)) {
    entries[name] = { value, source };
  }
  return entries;
}
const light = block(":root");
const dark = block(":root.pf-v5-theme-dark");

test("the theme repeats every token of the new look, in light and in dark", () => {
  for (const name of REPEATED) {
    assert.ok(light[name], `--nacho-${name} is missing in :root`);
    assert.ok(dark[name], `--nacho-${name} is missing in :root.pf-v5-theme-dark`);
  }
  assert.deepEqual(Object.keys(dark).sort(), REPEATED.toSorted());
});

test("each repeated value names its own token as the source", () => {
  for (const [name, { source }] of [...Object.entries(light), ...Object.entries(dark)]) {
    assert.equal(source, name, `--nacho-${name} names --${source}`);
  }
});

test("the light values are those of globals.css", () => {
  for (const [name, { value }] of Object.entries(light)) {
    if (name in colors.light) {
      assert.equal(value, colors.light[name], `--nacho-${name} (light)`);
    } else if (name in plain) {
      assert.equal(value, plain[name], `--nacho-${name}`);
    } else {
      assert.fail(`--${name} is not in globals.css`);
    }
  }
});

test("the dark values are those of globals.css", () => {
  for (const [name, { value }] of Object.entries(dark)) {
    if (name in colors.dark) {
      assert.equal(value, colors.dark[name], `--nacho-${name} (dark)`);
    } else {
      assert.fail(`--${name} is not in globals.css`);
    }
  }
});

test("the logo above the card is the app's", () => {
  const favicon = readFileSync(new URL("../../public/favicon.svg", import.meta.url));
  assert.deepEqual(readFileSync(new URL("img/logo.svg", themeDir)), favicon);
});

// The theme's texts: one key=value per line, comments start with #.
const loginDir = new URL("../../../keycloak/themes/nacho/login/", import.meta.url);
function bundle(language) {
  const entries = {};
  for (const line of readFileSync(new URL(`messages/messages_${language}.properties`, loginDir), "utf8").split("\n")) {
    if (line === "" || line.startsWith("#")) {
      continue;
    }
    assert.ok(!line.endsWith("\\"), `messages_${language}: a value continued on the next line is not read here`);
    const at = line.indexOf("=");
    entries[line.slice(0, at)] = line.slice(at + 1);
  }
  return entries;
}
const de = bundle("de");
const en = bundle("en");

test("the address field is called E-Mail-Adresse, also where the registration takes it from the user profile", () => {
  assert.equal(de.email, "E-Mail-Adresse");
  assert.equal(en.email, "Email address");
  // The sign-in and the forgotten password use the key email; the registration the displayName of the attribute.
  const realm = readFileSync(new URL("../../../../.infra/templates/keycloak-realm.yaml", import.meta.url), "utf8");
  assert.match(realm, /- name: email\n\s+displayName: \$\{email\}\n/);
});

test("an expired link opened without a sign-in under way says what expiredActionMessage says", () => {
  assert.equal(de.expiredActionTokenNoSessionMessage, de.expiredActionMessage);
  assert.ok(en.expiredActionTokenNoSessionMessage, "messages_en sets expiredActionTokenNoSessionMessage");
});

test("every copied template names the Keycloak it comes from, its checksum and its place in the specification", () => {
  const keycloak = new URL("../../../keycloak/", import.meta.url);
  const dockerfile = readFileSync(new URL("Dockerfile", keycloak), "utf8");
  const version = /^ARG KEYCLOAK_THEMES_JAR=org\.keycloak\.keycloak-themes-(\d+)\.(\d+)\.(\d+)\.jar$/m.exec(dockerfile);
  assert.ok(version, "the Dockerfile names the themes JAR");
  const [, major, minor, patch] = version;
  const readme = readFileSync(new URL("vendor/README.md", keycloak), "utf8");
  const specification = readFileSync(new URL("../../../../docs/specification.md", import.meta.url), "utf8");
  const identity = specification.slice(specification.indexOf("\n### 5.3 "), specification.indexOf("\n### 5.4 "));

  const copies = readdirSync(loginDir).filter((name) => name.endsWith(".ftl"));
  assert.ok(copies.includes("register.ftl") && copies.includes("login-otp.ftl"), "the theme's login folder is read");
  assert.match(readme, new RegExp(`themes JAR of Keycloak ${major}\\.${minor}\\.${patch}`));
  for (const name of copies) {
    const template = readFileSync(new URL(name, loginDir), "utf8");
    assert.ok(
      template.includes(`The Keycloak ${major}.${minor} template (theme/keycloak.v2/login/${name})`),
      `${name} names the template and the Keycloak version it is a copy of`,
    );
    assert.match(
      readme,
      new RegExp(`\`theme/keycloak\\.v2/login/${name.replace(".", "\\.")}\`\\s*\\| \`[0-9a-f]{64}\``),
    );
    assert.ok(identity.includes(`\`${name}\``), `section 5.3 of the specification names ${name}`);
  }
});
