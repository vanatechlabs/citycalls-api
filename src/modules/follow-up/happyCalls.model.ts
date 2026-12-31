import { Schema, model, Document, Types } from 'mongoose';

export const HAPPY_CALL_STATUSES = ['PENDING', 'COMPLETED', 'UNREACHABLE', 'RESCHEDULED'] as const;
export type HappyCallStatus = (typeof HAPPY_CALL_STATUSES)[number];

/** How the call went. `status` above is the older, coarser answer that released screens read. */
export const HAPPY_CALL_OUTCOMES = ['PENDING', 'SCHEDULED', 'ATTEMPTED', 'SUCCESSFUL', 'UNREACHABLE', 'CUSTOMER_DISSATISFIED', 'FOLLOW_UP_REQUIRED'] as const;
export type HappyCallOutcome = (typeof HAPPY_CALL_OUTCOMES)[number];

/** Every time somebody called; never changed afterwards. */
export interface HappyCallAttempt {
  at: Date;
  by?: Types.ObjectId;
  outcomeStatus: HappyCallOutcome;
  remarks?: string;
  customerSatisfaction?: number;
  nextFollowUpDate?: Date;
}

// docs/09-database-architecture.md §2 "happy_calls" — a distinct entity from
// the generic Call log because of its structured outcome fields (satisfaction,
// reopen/escalation flags), per docs/06-complete-workflow-document.md Stage 10.
export interface IHappyCall extends Document {
  serviceRequestId: Types.ObjectId;
  // Optional because a customer can submit their own in-app rating/feedback
  // (customers.service.ts's submitCustomerFeedback) before any staff Happy
  // Call has been scheduled — assignedTo only gets set once one actually is.
  assignedTo?: Types.ObjectId;
  performedBy?: Types.ObjectId;
  callDate?: Date;
  callTime?: string;
  status: HappyCallStatus;
  /** Missing on calls the migration has not reached yet. */
  outcomeStatus?: HappyCallOutcome;
  attempts: HappyCallAttempt[];
  outcome?: string;
  customerSatisfaction?: number; // 1-5
  remarks?: string;
  reopenRequested: boolean;
  escalationRequired: boolean;
  nextFollowUpDate?: Date;
  recordingUrl?: string;
  retryCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const happyCallSchema = new Schema<IHappyCall>(
  {
    serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest', required: true },
    assignedTo: { type: Schema.Types.ObjectId, ref: 'User' },
    performedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    callDate: { type: Date },
    callTime: { type: String },
    status: { type: String, enum: HAPPY_CALL_STATUSES, default: 'PENDING' },
    outcomeStatus: { type: String, enum: HAPPY_CALL_OUTCOMES, default: 'PENDING' },
    attempts: {
      type: [new Schema<HappyCallAttempt>({
        at: { type: Date, required: true },
        by: { type: Schema.Types.ObjectId, ref: 'User' },
        outcomeStatus: { type: String, enum: HAPPY_CALL_OUTCOMES, required: true },
        remarks: String,
        customerSatisfaction: Number,
        nextFollowUpDate: Date,
      }, { _id: false })],
      default: [],
    },
    outcome: { type: String },
    customerSatisfaction: { type: Number, min: 1, max: 5 },
    remarks: { type: String },
    reopenRequested: { type: Boolean, default: false },
    escalationRequired: { type: Boolean, default: false },
    nextFollowUpDate: { type: Date },
    recordingUrl: { type: String },
    retryCount: { type: Number, default: 0 },
  },
  { timestamps: true }
);

happyCallSchema.index({ serviceRequestId: 1 }, { unique: true });
happyCallSchema.index({ assignedTo: 1, status: 1 });
happyCallSchema.index({ outcomeStatus: 1, nextFollowUpDate: 1 });

export const HappyCallModel = model<IHappyCall>('HappyCall', happyCallSchema);
