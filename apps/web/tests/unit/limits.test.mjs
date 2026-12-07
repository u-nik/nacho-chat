import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import {
  DIRECT_OTHERS_MAX,
  EMAIL_MAX_LENGTH,
  ICON_MAX_LENGTH,
  INVITATION_LINK_DAYS,
  INVITATION_LINK_USES,
  INVITATION_TOKEN_LENGTH,
  LIMITS,
  NAME_MAX_LENGTH,
  SLUG_MAX_LENGTH,
  SLUG_MIN_LENGTH,
} from "../../src/constants/limits.ts";

const spec = parse(readFileSync(new URL("../../../server/openapi/openapi.yaml", import.meta.url), "utf8"));
const schemas = spec.components.schemas;

test("die Grenzen in den Texten sind die aus x-limits des Vertrags", () => {
  for (const [name, value] of Object.entries(LIMITS)) {
    assert.equal(value, spec["x-limits"][name], name);
  }
});

test("Namen sind überall gleich lang begrenzt", () => {
  assert.equal(schemas.AccountUpdate.properties.name.maxLength, NAME_MAX_LENGTH);
  assert.equal(schemas.SpaceCreate.properties.name.maxLength, NAME_MAX_LENGTH);
  assert.equal(schemas.SpaceUpdate.properties.name.maxLength, NAME_MAX_LENGTH);
  assert.equal(schemas.MemberUpdate.properties.displayName.maxLength, NAME_MAX_LENGTH);
});

test("Kurzname, Icon und E-Mail-Adresse", () => {
  assert.equal(schemas.SpaceCreate.properties.slug.minLength, SLUG_MIN_LENGTH);
  assert.equal(schemas.SpaceCreate.properties.slug.maxLength, SLUG_MAX_LENGTH);
  assert.equal(schemas.SpaceCreate.properties.icon.maxLength, ICON_MAX_LENGTH);
  assert.equal(schemas.SpaceUpdate.properties.icon.maxLength, ICON_MAX_LENGTH);
  assert.equal(schemas.InvitationCreate.properties.email.maxLength, EMAIL_MAX_LENGTH);
});

test("Einladungslinks: Laufzeit, Nutzungen und Länge des Tokens", () => {
  const { expiresInDays, maxUses } = schemas.InvitationCreate.properties;
  assert.equal(expiresInDays.minimum, INVITATION_LINK_DAYS.min);
  assert.equal(expiresInDays.maximum, INVITATION_LINK_DAYS.max);
  assert.equal(maxUses.minimum, INVITATION_LINK_USES.min);
  assert.equal(maxUses.maximum, INVITATION_LINK_USES.max);
  const token = spec.components.parameters.InvitationToken.schema;
  assert.equal(token.minLength, INVITATION_TOKEN_LENGTH);
  assert.equal(token.maxLength, INVITATION_TOKEN_LENGTH);
});

test("Nachrichten sind beim Senden und Bearbeiten gleich lang begrenzt", () => {
  assert.equal(schemas.MessageCreate.properties.body.maxLength, LIMITS.messageLength);
  assert.equal(schemas.MessageUpdate.properties.body.maxLength, LIMITS.messageLength);
});

test("Name, Thema und Beschreibung eines Channels sind beim Anlegen und Ändern gleich lang begrenzt", () => {
  for (const schema of [schemas.ChannelCreate, schemas.ConversationUpdate]) {
    assert.equal(schema.properties.name.maxLength, LIMITS.channelNameLength);
    assert.equal(schema.properties.topic.maxLength, LIMITS.channelTopicLength);
    assert.equal(schema.properties.description.maxLength, LIMITS.channelDescriptionLength);
  }
});

test("eine Direktnachricht nennt die anderen: einen weniger, als sie Teilnehmer haben darf", () => {
  const { memberIds } = schemas.DirectConversationOpen.properties;
  assert.equal(memberIds.minItems, 1);
  assert.equal(memberIds.maxItems, DIRECT_OTHERS_MAX);
});
