import { Schema, model, Document, Types } from 'mongoose';
import { ROLES, Role } from '../users/users.types';
import { ASSIGNEE_TYPES, AssigneeType, SERVICE_REQUEST_STATUSES, ServiceRequestStatus } from './serviceRequests.model';

export const ASSIGNMENT_ACTIONS = ['ASSIGNED', 'REASSIGNED', 'ACCEPTED', 'REJECTED', 'ESCALATED'] as const;
export type AssignmentAction = (typeof ASSIGNMENT_ACTIONS)[number];

export const ASSIGNMENT_METHODS = ['MANUAL', 'RULE_ENGINE', 'BYPASS'] as const;
export type AssignmentMethod = (typeof ASSIGNMENT_METHODS)[number];

/** How the person was chosen: by hand, by the system, from the recommended list, or against a warning. */
export const ASSIGNMENT_MODES = ['MANUAL', 'AUTOMATIC', 'RECOMMENDED', 'OVERRIDE'] as const;
export type AssignmentMode = (typeof ASSIGNMENT_MODES)[number];

/** Who was told about a change of assignee, and with which message. */
export interface AssignmentNotice {
  to: 'NEW_ASSIGNEE' | 'PREVIOUS_ASSIGNEE' | 'CUSTOMER';
  userId?: Types.ObjectId;
  trigger: string;
}

// docs/09-database-architecture.md §2 "assignment_history" — append-only,
// never overwritten, per docs/01-business-requirements-document.md §3.4.
export interface IAssignmentHistory extends Document {
  serviceRequestId: Types.ObjectId;
  fromAssigneeType?: AssigneeType;
  fromAssigneeId?: Types.ObjectId;
  toAssigneeType?: AssigneeType;
  toAssigneeId?: Types.ObjectId;
  action: AssignmentAction;
  reason?: string;
  actorId: Types.ObjectId;
  actorRole: Role;
  method: AssignmentMethod;
  timestamp: Date;
  // Everything below is missing on rows written before 2027.
  mode?: AssignmentMode;
  fromTechnicianUserId?: Types.ObjectId;
  toTechnicianUserId?: Types.ObjectId;
  statusBefore?: ServiceRequestStatus;
  statusAfter?: ServiceRequestStatus;
  /** What the office chose to overlook (mode OVERRIDE). */
  overriddenBlockers?: { code: string; message: string }[];
  notified?: AssignmentNotice[];
}

const assignmentHistorySchema = new Schema<IAssignmentHistory>({
  serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest', required: true },
  fromAssigneeType: { type: String, enum: ASSIGNEE_TYPES },
  fromAssigneeId: { type: Schema.Types.ObjectId },
  toAssigneeType: { type: String, enum: ASSIGNEE_TYPES },
  toAssigneeId: { type: Schema.Types.ObjectId },
  action: { type: String, enum: ASSIGNMENT_ACTIONS, required: true },
  reason: { type: String },
  actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  actorRole: { type: String, enum: ROLES, required: true },
  method: { type: String, enum: ASSIGNMENT_METHODS, required: true },
  timestamp: { type: Date, default: Date.now },
  mode: { type: String, enum: ASSIGNMENT_MODES },
  fromTechnicianUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  toTechnicianUserId: { type: Schema.Types.ObjectId, ref: 'User' },
  statusBefore: { type: String, enum: SERVICE_REQUEST_STATUSES },
  statusAfter: { type: String, enum: SERVICE_REQUEST_STATUSES },
  overriddenBlockers: { type: [new Schema({ code: String, message: String }, { _id: false })], default: undefined },
  notified: {
    type: [new Schema({ to: { type: String, enum: ['NEW_ASSIGNEE', 'PREVIOUS_ASSIGNEE', 'CUSTOMER'] }, userId: Schema.Types.ObjectId, trigger: String }, { _id: false })],
    default: undefined,
  },
});

assignmentHistorySchema.index({ serviceRequestId: 1, timestamp: -1 });
// Performance of partners over a period.
assignmentHistorySchema.index({ timestamp: -1, action: 1 });

export const AssignmentHistoryModel = model<IAssignmentHistory>('AssignmentHistory', assignmentHistorySchema);
