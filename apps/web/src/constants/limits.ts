// Grenzen aus ../server/openapi/openapi.yaml (x-limits und Schemas); tests/unit/limits.test.mjs hält beide gleich.
export const LIMITS = {
  spacesPerAccount: 50,
  spacesCreatedPerDay: 5,
  invitationsPerSpaceAndDay: 200,
  emailInvitationDays: 7,
  pageSizeDefault: 50,
  pageSizeMax: 100,
  messageLength: 10000,
  mentionsPerMessage: 50,
  reactionsPerMessage: 20,
  presenceWatchMembers: 200,
  channelNameLength: 80,
  channelTopicLength: 250,
  channelDescriptionLength: 1000,
  directConversationMembers: 8,
  fileSize: 104857600,
  fileNameLength: 255,
  attachmentsPerMessage: 10,
  uploadsPerMemberAndHour: 200,
  channelsPerSpace: 1000,
  pictureBytes: 524288,
  pictureSourceSide: 1024,
  pictureSide: 256,
  searchQueryLength: 200,
} as const;

// Längen zählt der Vertrag in Zeichen (Codepoints); ein Zeichen belegt im Eingabefeld bis zu zwei Einheiten.
export const NAME_MAX_LENGTH = 80;
export const NAME_INPUT_MAX_LENGTH = NAME_MAX_LENGTH * 2;
export const SLUG_MIN_LENGTH = 2;
export const SLUG_MAX_LENGTH = 63;
export const ICON_MAX_LENGTH = 16;
export const ICON_INPUT_MAX_LENGTH = ICON_MAX_LENGTH * 2;
export const EMAIL_MAX_LENGTH = 255;
export const INVITATION_TOKEN_LENGTH = 43;
export const CHANNEL_NAME_INPUT_MAX_LENGTH = LIMITS.channelNameLength * 2;
export const CHANNEL_TOPIC_INPUT_MAX_LENGTH = LIMITS.channelTopicLength * 2;
// Eine Direktnachricht hat mit der eigenen Person höchstens so viele Teilnehmer; wählen lassen sich die anderen.
export const DIRECT_OTHERS_MAX = LIMITS.directConversationMembers - 1;

export const INVITATION_LINK_DAYS = { min: 1, max: 30, default: 7 } as const;
export const INVITATION_LINK_USES = { min: 1, max: 1000 } as const;

// Steht im Vertrag nur als Text an PUT /spaces/{spaceId}/deletion; die tatsächliche Frist nennt `purgeAt`.
export const SPACE_RESTORE_DAYS = 30;
