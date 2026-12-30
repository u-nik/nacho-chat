import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parse } from "yaml";
import {
  DIRECT_OTHERS_MAX,
  DOMAIN_MAX_LENGTH,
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

test("the limits in the texts are those from x-limits of the contract", () => {
  for (const [name, value] of Object.entries(LIMITS)) {
    assert.equal(value, spec["x-limits"][name], name);
  }
});

test("names have the same length limit everywhere", () => {
  assert.equal(schemas.AccountUpdate.properties.name.maxLength, NAME_MAX_LENGTH);
  assert.equal(schemas.SpaceCreate.properties.name.maxLength, NAME_MAX_LENGTH);
  assert.equal(schemas.SpaceUpdate.properties.name.maxLength, NAME_MAX_LENGTH);
  assert.equal(schemas.MemberUpdate.properties.displayName.maxLength, NAME_MAX_LENGTH);
});

test("slug, icon and email address", () => {
  assert.equal(schemas.SpaceCreate.properties.slug.minLength, SLUG_MIN_LENGTH);
  assert.equal(schemas.SpaceCreate.properties.slug.maxLength, SLUG_MAX_LENGTH);
  assert.equal(schemas.SpaceCreate.properties.icon.maxLength, ICON_MAX_LENGTH);
  assert.equal(schemas.SpaceUpdate.properties.icon.maxLength, ICON_MAX_LENGTH);
  assert.equal(schemas.InvitationCreate.properties.email.maxLength, EMAIL_MAX_LENGTH);
  assert.equal(schemas.SpaceDomainCreate.properties.domain.maxLength, DOMAIN_MAX_LENGTH);
});

test("invitation links: lifetime, uses and token length", () => {
  const { expiresInDays, maxUses } = schemas.InvitationCreate.properties;
  assert.equal(expiresInDays.minimum, INVITATION_LINK_DAYS.min);
  assert.equal(expiresInDays.maximum, INVITATION_LINK_DAYS.max);
  assert.equal(maxUses.minimum, INVITATION_LINK_USES.min);
  assert.equal(maxUses.maximum, INVITATION_LINK_USES.max);
  const token = spec.components.parameters.InvitationToken.schema;
  assert.equal(token.minLength, INVITATION_TOKEN_LENGTH);
  assert.equal(token.maxLength, INVITATION_TOKEN_LENGTH);
});

test("messages have the same length limit when sending and editing", () => {
  assert.equal(schemas.MessageCreate.properties.body.maxLength, LIMITS.messageLength);
  assert.equal(schemas.MessageUpdate.properties.body.maxLength, LIMITS.messageLength);
});

test("a scheduled message takes what a message takes, now and when its text changes", () => {
  assert.equal(schemas.ScheduledMessageCreate.properties.body.maxLength, LIMITS.messageLength);
  assert.equal(schemas.ScheduledMessageUpdate.properties.body.maxLength, LIMITS.messageLength);
  assert.equal(schemas.ScheduledMessageCreate.properties.attachments.maxItems, LIMITS.attachmentsPerMessage);
  assert.equal(schemas.MessageCreate.properties.attachments.maxItems, LIMITS.attachmentsPerMessage);
});

test("name, topic and description of a channel have the same length limits when creating and updating", () => {
  for (const schema of [schemas.ChannelCreate, schemas.ConversationUpdate]) {
    assert.equal(schema.properties.name.maxLength, LIMITS.channelNameLength);
    assert.equal(schema.properties.topic.maxLength, LIMITS.channelTopicLength);
    assert.equal(schema.properties.description.maxLength, LIMITS.channelDescriptionLength);
  }
});

test("handle, name and description of a group have the same length limits when creating and updating", () => {
  for (const schema of [schemas.GroupCreate, schemas.GroupUpdate]) {
    assert.equal(schema.properties.handle.maxLength, LIMITS.groupHandleLength);
    assert.equal(schema.properties.name.maxLength, NAME_MAX_LENGTH);
    assert.equal(schema.properties.description.maxLength, LIMITS.groupDescriptionLength);
  }
});

test("the reason of a suspension has the length the form checks", () => {
  assert.equal(schemas.SpaceSuspensionRequest.properties.reason.maxLength, LIMITS.suspensionReasonLength);
});

test("the search of the administration takes as much as a name can have", () => {
  const { parameters } = spec.paths["/api/v1/admin/spaces"].get;
  assert.equal(parameters.find((parameter) => parameter.name === "query").schema.maxLength, NAME_MAX_LENGTH);
});

test("name and description of a role have the same length limits when creating and updating", () => {
  for (const schema of [schemas.SpaceRoleCreate, schemas.SpaceRoleUpdate]) {
    assert.equal(schema.properties.name.maxLength, LIMITS.roleNameLength);
    assert.equal(schema.properties.description.maxLength, LIMITS.roleDescriptionLength);
  }
});

test("a direct message names the others: one fewer than the participants it may have", () => {
  const { memberIds } = schemas.DirectConversationOpen.properties;
  assert.equal(memberIds.minItems, 1);
  assert.equal(memberIds.maxItems, DIRECT_OTHERS_MAX);
});

test("bots and tokens have the limits of the contract", () => {
  assert.equal(schemas.BotCreate.properties.name.maxLength, LIMITS.botNameLength);
  assert.equal(schemas.BotUpdate.properties.name.maxLength, LIMITS.botNameLength);
  assert.equal(schemas.BotCreate.properties.description.maxLength, LIMITS.botDescriptionLength);
  assert.equal(schemas.BotTokenCreate.properties.name.maxLength, LIMITS.tokenNameLength);
});

test("the references of a message are looked up a page of channels at a time", () => {
  const { parameters } = spec.paths["/api/v1/spaces/{spaceId}/channels"].get;
  const ids = parameters.find((parameter) => parameter.name === "id");
  assert.equal(ids.schema.maxItems, LIMITS.pageSizeMax);
});

test("the token of an invitation into a shared channel has the length of every invitation token", () => {
  assert.equal(schemas.SharedChannelCreate.properties.token.minLength, INVITATION_TOKEN_LENGTH);
  assert.equal(schemas.SharedChannelCreate.properties.token.maxLength, INVITATION_TOKEN_LENGTH);
  assert.equal(schemas.SharedChannelCreate.properties.memberIds.maxItems, LIMITS.sharedChannelPeoplePerRequest);
});

test("a step branch: its branches, the name of a branch and the comparisons of a branch", () => {
  const { branches, otherwise } = schemas.WorkflowStepBranch.properties;
  const { name, conditions, steps } = schemas.WorkflowBranch.properties;
  assert.equal(branches.maxItems, LIMITS.branchesPerStep);
  assert.equal(name.maxLength, LIMITS.branchNameLength);
  assert.equal(conditions.maxItems, LIMITS.conditionsPerStep);
  assert.equal(steps.maxItems, LIMITS.stepsPerWorkflow);
  assert.equal(otherwise.maxItems, LIMITS.stepsPerWorkflow);
});

test("an import takes an archive of at most the size in the contract, and as many channels as a Space has", () => {
  assert.equal(schemas.SpaceImportCreate.properties.size.maximum, LIMITS.importSize);
  assert.equal(schemas.SpaceImportSelection.properties.channels.maxItems, LIMITS.channelsPerSpace);
  assert.equal(schemas.ImportChannelChoice.properties.name.maxLength, LIMITS.channelNameLength);
});

test("a period of retention has the same limits for a Space and for a channel", () => {
  const { channels, directMessages } = schemas.SpaceRetentionUpdate.properties;
  for (const days of [channels, directMessages, schemas.ConversationRetentionUpdate.properties.days]) {
    assert.deepEqual([days.minimum, days.maximum], [1, LIMITS.retentionMaxDays]);
  }
});
