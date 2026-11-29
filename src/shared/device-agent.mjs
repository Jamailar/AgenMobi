import { z } from 'zod';
import { id, videoTaskAnswerFields } from './contracts.mjs';

export { fillTemplate, templateVariables, workflowText } from './agent-template.mjs';

const prompt = z.string().trim().min(1).max(4000);
const variables = z.record(z.string().min(1).max(40), z.string().max(500)).optional();
const weekdays = z.array(z.number().int().min(0).max(6)).min(1).max(7);
const shape = fields => z.object(fields).strict();
const urls = z.array(z.url({ protocol: /^https?$/ }).max(4000)).max(20).optional();
const approval = z.enum(['auto', 'before_phone']);
/** One step of a workflow: a short title the flow chart shows, and optional detail for the AI. */
export const workflowStep = z.object({
  title: z.string().trim().min(1).max(60),
  detail: z.string().trim().max(400).optional(),
}).strict();
export const workflowSteps = z.array(workflowStep).max(30);
export const deviceAgentCommands = {
  startDeviceAgent: shape({ deviceId: id, prompt: z.string().trim().min(1).max(8000), templateId: id.optional(), selectionId: id.optional(), urls, variables }),
  runAgentTemplate: shape({ deviceIds: z.array(id).min(1).max(100), templateId: id.optional(), prompt: prompt.optional(), variables,
    message: z.string().trim().max(4000).optional(), selectionId: id.optional(), urls }),
  cancelDeviceAgent: shape({ id }),
  resumeDeviceAgent: shape({ deviceId: id, id }),
  confirmDeviceAgent: shape({ id, confirmationId: id, approved: z.boolean(), answer: z.string().trim().max(4000).optional(),
    fields: shape(videoTaskAnswerFields).optional(),
    revision: z.number().int().positive().optional(), replyId: z.uuid().optional() }),
  clearDeviceAgentHistory: shape({ deviceId: id }),
  saveAgentTemplate: shape({ id: id.optional(), name: z.string().trim().min(1).max(80), prompt: z.string().trim().max(4000),
    steps: workflowSteps.optional(), description: z.string().trim().max(200).optional(), pinned: z.boolean().optional(), approval: approval.optional(),
    deviceIds: z.array(id).max(64).optional(), externalApproval: z.boolean().optional() }),
  deleteAgentTemplate: shape({ id }),
  saveAgentSchedule: shape({ id: id.optional(), deviceId: id, templateId: id, enabled: z.boolean(),
    frequency: z.enum(['daily', 'weekly']), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
    weekdays: weekdays.optional(), weekday: z.number().int().min(0).max(6).optional(), variables }),
  deleteAgentSchedule: shape({ id }),
  runAgentScheduleNow: shape({ id }),
  setWorkflowApi: shape({ enabled: z.boolean() }),
  resetWorkflowApiToken: shape({}),
};
