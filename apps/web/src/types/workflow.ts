import type { Schema } from "./schema";

export type Workflow = Schema<"Workflow">;
export type WorkflowStep = Schema<"WorkflowStep">;
export type SendMessageStep = Schema<"WorkflowStepSendMessage">;
export type WebRequestStep = Schema<"WorkflowStepWebRequest">;
export type WorkflowTrigger = Schema<"WorkflowTrigger">;
export type WorkflowTriggerVariable = Schema<"WorkflowTriggerVariable">;
export type WorkflowTriggerVariableType = Schema<"WorkflowTriggerVariableType">;
export type WorkflowDestination = Schema<"WorkflowDestination">;
export type WorkflowButton = Schema<"WorkflowButton">;
export type WorkflowChoosers = Schema<"WorkflowChoosers">;
export type WorkflowChannel = Schema<"WorkflowChannel">;
export type WorkflowRun = Schema<"WorkflowRun">;
export type WorkflowRunDetail = Schema<"WorkflowRunDetail">;
export type ChannelWorkflow = Schema<"ChannelWorkflow">;
