import { Schema, Types, model } from 'mongoose';

// Jobs waiting to be handed out by themselves. Kept in the database, so a
// restart loses nothing and two servers can share the work.

/** DONE = nothing left to do for the system: assigned, closed, or left to the office. */
export const QUEUE_STATUSES = ['WAITING', 'PAUSED', 'EXHAUSTED', 'DONE'] as const;
export type QueueStatus = (typeof QUEUE_STATUSES)[number];

export const WAITING_REASONS = {
  NEW: 'New job',
  REJECTED: 'Turned down by the last technician',
  NOT_ACCEPTED: 'Not accepted in time',
  GIVEN_BACK: 'Given back by the technician',
  REOPENED: 'Repeat visit',
  ASKED: 'Asked by the office',
} as const;
export type WaitingReason = keyof typeof WAITING_REASONS;

export interface DispatchQueueEntry {
  _id: Types.ObjectId;
  serviceRequestId: Types.ObjectId;
  status: QueueStatus;
  because: WaitingReason;
  /** Since when nobody has the job. */
  waitingSince: Date;
  dueAt: Date;
  attempts: number;
  /** The office was told that nobody could be found; once per wait. */
  escalatedAt?: Date;
  lastAttemptAt?: Date;
  lastReason?: string;
  /** Which server is trying it now, and until when others must keep off. */
  lease?: { owner: string; until: Date };
  pausedBy?: Types.ObjectId;
  /** Why it left the queue; BY_HAND = the settings leave this job to the office. */
  closedBecause?: 'ASSIGNED' | 'JOB_CLOSED' | 'BY_HAND';
  updatedAt: Date;
}

const queueSchema = new Schema<DispatchQueueEntry>(
  {
    serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest', required: true, unique: true },
    status: { type: String, enum: QUEUE_STATUSES, required: true },
    because: { type: String, enum: Object.keys(WAITING_REASONS), required: true },
    waitingSince: { type: Date, required: true },
    dueAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    escalatedAt: Date,
    lastAttemptAt: Date,
    lastReason: String,
    lease: { type: new Schema({ owner: String, until: Date }, { _id: false }), required: false },
    pausedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    closedBecause: { type: String, enum: ['ASSIGNED', 'JOB_CLOSED', 'BY_HAND'] },
  },
  { timestamps: true },
);
queueSchema.index({ status: 1, dueAt: 1 });
export const DispatchQueueModel = model<DispatchQueueEntry>('DispatchQueue', queueSchema);

export const ATTEMPT_RESULTS = ['ASSIGNED', 'NOBODY', 'NO_BRANCH', 'TOO_LATE', 'ALREADY_ASSIGNED', 'INTERRUPTED', 'ERROR'] as const;
export type AttemptResult = (typeof ATTEMPT_RESULTS)[number];

/** One line per try; never changed afterwards. */
export interface DispatchAttempt {
  _id: Types.ObjectId;
  serviceRequestId: Types.ObjectId;
  at: Date;
  attempt: number;
  trigger: 'TIMER' | 'RUN_NOW';
  result: AttemptResult;
  reason: string;
  assigneeType?: string;
  assigneeId?: Types.ObjectId;
  assigneeName?: string;
  considered: number;
  eligible: number;
  /** Who pressed "Assign now". */
  actorId?: Types.ObjectId;
}

const attemptSchema = new Schema<DispatchAttempt>({
  serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest', required: true },
  at: { type: Date, required: true },
  attempt: { type: Number, required: true },
  trigger: { type: String, enum: ['TIMER', 'RUN_NOW'], required: true },
  result: { type: String, enum: ATTEMPT_RESULTS, required: true },
  reason: { type: String, required: true },
  assigneeType: String,
  assigneeId: Schema.Types.ObjectId,
  assigneeName: String,
  considered: { type: Number, default: 0 },
  eligible: { type: Number, default: 0 },
  actorId: { type: Schema.Types.ObjectId, ref: 'User' },
});
attemptSchema.index({ serviceRequestId: 1, at: -1 });
export const DispatchAttemptModel = model<DispatchAttempt>('DispatchAttempt', attemptSchema);

/**
 * One small record per person, touched by every transaction that gives them a
 * job: two jobs handed to the same person at the same moment follow each other,
 * and the second one sees the first.
 */
const lockSchema = new Schema<{ _id: string; n: number }>({ _id: { type: String, required: true }, n: { type: Number, default: 0 } }, { versionKey: false });
export const AssigneeLockModel = model<{ _id: string; n: number }>('AssigneeLock', lockSchema);
