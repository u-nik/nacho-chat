// Limits from ../server/openapi/openapi.yaml (x-limits and schemas); tests/unit/limits.test.mjs keeps both in sync.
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
  pinsPerConversation: 100,
  acknowledgementUndoMinutes: 5,
  versionsPerMessage: 50,
  linksPerConversation: 25,
  linkTitleLength: 80,
  linkUrlLength: 2000,
  presenceWatchMembers: 200,
  channelNameLength: 80,
  channelTopicLength: 250,
  channelDescriptionLength: 1000,
  directConversationMembers: 8,
  fileSize: 104857600,
  fileNameLength: 255,
  attachmentsPerMessage: 10,
  uploadsPerMemberAndHour: 200,
  mediaDurationMs: 86400000,
  mediaSide: 16384,
  deletedFileDays: 30,
  channelsPerSpace: 1000,
  importSize: 1073741824,
  importsPerSpaceAndDay: 10,
  importArchiveDays: 7,
  readAllConversations: 1000,
  guestChannelsPerInvitation: 20,
  channelInvitationDays: 7,
  sharedChannelPeoplePerRequest: 100,
  scheduledMessagesPerMember: 100,
  draftsPerMember: 200,
  mentionsPerDraft: 100,
  scheduleMinSeconds: 60,
  scheduleMaxDays: 120,
  notificationPauseMaxDays: 30,
  customStatusLength: 100,
  memberTitleLength: 100,
  memberPhoneLength: 40,
  customStatusMaxDays: 366,
  retentionMaxDays: 3650,
  retentionNoticeDays: 7,
  retentionCountMax: 100000,
  savedMessagesPerMember: 500,
  selfDeletingDays: 7,
  keywordsPerMember: 20,
  keywordMinLength: 2,
  keywordLength: 50,
  keywordWords: 3,
  pictureBytes: 524288,
  pictureSourceSide: 1024,
  pictureSide: 256,
  customEmojiPerSpace: 500,
  customEmojiNameLength: 32,
  customEmojiBytes: 262144,
  customEmojiSourceSide: 1024,
  customEmojiSide: 128,
  customEmojiFrames: 100,
  searchQueryLength: 200,
  searchBeginningLength: 3,
  rankedSearchResults: 500,
  rolesPerSpace: 50,
  roleNameLength: 40,
  roleDescriptionLength: 250,
  groupsPerSpace: 200,
  membersPerGroup: 1000,
  groupHandleLength: 80,
  groupDescriptionLength: 1000,
  groupMentionsPerMessage: 5,
  groupMentionFreeMembers: 50,
  botsPerSpace: 50,
  botNameLength: 80,
  botDescriptionLength: 250,
  tokensPerBot: 10,
  tokenNameLength: 80,
  passkeysPerAccount: 20,
  passkeyNameLength: 80,
  connectionsPerToken: 5,
  webhooksPerChannel: 10,
  channelGroupsPerMember: 50,
  channelGroupNameLength: 80,
  customCommandsPerSpace: 100,
  customCommandNameLength: 32,
  customCommandDescriptionLength: 200,
  customCommandUsageLength: 100,
  customCommandUrlLength: 2000,
  commandTimeoutSeconds: 3,
  commandsAtOncePerSpace: 10,
  commandResponseMinutes: 30,
  commandResponseUses: 5,
  eventSubscriptionsPerBot: 5,
  eventSubscriptionUrlLength: 2000,
  eventDeliveryTimeoutSeconds: 5,
  eventDeliveryRetryHours: 24,
  eventDeliveriesWaiting: 1000,
  eventPauseSeconds: 60,
  eventDeliveriesListed: 100,
  eventDeliveriesKeptDays: 7,
  workflowsPerSpace: 50,
  workflowFileBytes: 262144,
  workflowNameLength: 80,
  workflowDescriptionLength: 1000,
  stepsPerWorkflow: 50,
  channelsPerWorkflow: 25,
  workflowsPerChannel: 20,
  buttonsPerMessage: 5,
  buttonLabelLength: 40,
  choosersPerMessage: 20,
  buttonsDefaultHours: 168,
  buttonsMinHours: 1,
  buttonsMaxHours: 720,
  formFields: 20,
  formTitleLength: 80,
  formIntroLength: 1000,
  formLabelLength: 80,
  formHintLength: 200,
  formOptionLength: 80,
  formOptionsMin: 2,
  formOptionsMax: 50,
  formTextLength: 200,
  formLongTextLength: 3000,
  triggerKeywords: 10,
  triggerKeywordLength: 50,
  delayMaxDays: 30,
  conditionsPerStep: 5,
  comparisonValueLength: 200,
  webRequestStepsPerWorkflow: 5,
  webRequestUrlLength: 2000,
  webRequestDataKeys: 20,
  webRequestDataKeyLength: 64,
  webRequestTextLength: 2000,
  webRequestOutputs: 10,
  webRequestOutputNameLength: 32,
  stepKeyLength: 32,
  webRequestTimeoutSeconds: 5,
  triggerVariables: 20,
  triggerVariableKeyLength: 32,
  triggerTextLength: 2000,
  triggerEmailLength: 255,
  workflowHookBurst: 10,
  branchesMinPerStep: 2,
  branchesPerStep: 5,
  branchNameLength: 40,
  branchLevels: 2,
  domainsPerSpace: 10,
  domainGraceDays: 7,
} as const;

// The contract counts lengths in characters (code points); a character takes up to two units in the composer.
export const NAME_MAX_LENGTH = 80;
export const NAME_INPUT_MAX_LENGTH = NAME_MAX_LENGTH * 2;
export const SLUG_MIN_LENGTH = 2;
export const SLUG_MAX_LENGTH = 63;
export const ICON_MAX_LENGTH = 16;
export const ICON_INPUT_MAX_LENGTH = ICON_MAX_LENGTH * 2;
export const EMAIL_MAX_LENGTH = 255;
export const DOMAIN_MAX_LENGTH = 253;
export const DOMAIN_INPUT_MAX_LENGTH = DOMAIN_MAX_LENGTH * 2;
export const INVITATION_TOKEN_LENGTH = 43;
export const CHANNEL_NAME_INPUT_MAX_LENGTH = LIMITS.channelNameLength * 2;
export const CHANNEL_TOPIC_INPUT_MAX_LENGTH = LIMITS.channelTopicLength * 2;
export const MEMBER_TITLE_INPUT_MAX_LENGTH = LIMITS.memberTitleLength * 2;
export const MEMBER_PHONE_INPUT_MAX_LENGTH = LIMITS.memberPhoneLength * 2;
export const CUSTOM_STATUS_INPUT_MAX_LENGTH = LIMITS.customStatusLength * 2;
export const BOT_NAME_INPUT_MAX_LENGTH = LIMITS.botNameLength * 2;
export const BOT_DESCRIPTION_INPUT_MAX_LENGTH = LIMITS.botDescriptionLength * 2;
export const TOKEN_NAME_INPUT_MAX_LENGTH = LIMITS.tokenNameLength * 2;
export const PASSKEY_NAME_INPUT_MAX_LENGTH = LIMITS.passkeyNameLength * 2;
export const ROLE_NAME_INPUT_MAX_LENGTH = LIMITS.roleNameLength * 2;
export const ROLE_DESCRIPTION_INPUT_MAX_LENGTH = LIMITS.roleDescriptionLength * 2;
export const GROUP_HANDLE_INPUT_MAX_LENGTH = LIMITS.groupHandleLength * 2;
export const LINK_TITLE_INPUT_MAX_LENGTH = LIMITS.linkTitleLength * 2;
export const COMMAND_NAME_INPUT_MAX_LENGTH = LIMITS.customCommandNameLength * 2;
export const COMMAND_USAGE_INPUT_MAX_LENGTH = LIMITS.customCommandUsageLength * 2;
export const COMMAND_DESCRIPTION_INPUT_MAX_LENGTH = LIMITS.customCommandDescriptionLength * 2;
export const COMMAND_URL_INPUT_MAX_LENGTH = LIMITS.customCommandUrlLength * 2;
export const SUBSCRIPTION_URL_INPUT_MAX_LENGTH = LIMITS.eventSubscriptionUrlLength * 2;
export const WORKFLOW_NAME_INPUT_MAX_LENGTH = LIMITS.workflowNameLength * 2;
export const WORKFLOW_DESCRIPTION_INPUT_MAX_LENGTH = LIMITS.workflowDescriptionLength * 2;
export const BUTTON_LABEL_INPUT_MAX_LENGTH = LIMITS.buttonLabelLength * 2;
// The key of a step that provides variables (specification 3.25).
export const STEP_KEY_MAX_LENGTH = LIMITS.stepKeyLength;
export const TRIGGER_KEYWORD_INPUT_MAX_LENGTH = LIMITS.triggerKeywordLength * 2;
export const COMPARISON_VALUE_INPUT_MAX_LENGTH = LIMITS.comparisonValueLength * 2;
export const WEB_REQUEST_URL_INPUT_MAX_LENGTH = LIMITS.webRequestUrlLength * 2;
export const WEB_REQUEST_TEXT_INPUT_MAX_LENGTH = LIMITS.webRequestTextLength * 2;
// A key is ASCII only, one unit a character; a longer one the field takes and marks as too long.
export const TRIGGER_VARIABLE_KEY_INPUT_MAX_LENGTH = LIMITS.triggerVariableKeyLength * 2;
export const BRANCH_NAME_INPUT_MAX_LENGTH = LIMITS.branchNameLength * 2;
// A direct message has at most this many participants including the person themselves; the others can be chosen.
export const DIRECT_OTHERS_MAX = LIMITS.directConversationMembers - 1;

export const INVITATION_LINK_DAYS = { min: 1, max: 30, default: 7 } as const;
export const INVITATION_LINK_USES = { min: 1, max: 1000 } as const;

// Stated in the contract only as text on PUT /spaces/{spaceId}/deletion; `purgeAt` names the actual deadline.
export const SPACE_RESTORE_DAYS = 30;
