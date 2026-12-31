import { Document, Schema, Types, model } from 'mongoose';

// "Please cancel this" from the customer or the technician, answered by the
// office. Same idea as reopen requests (follow-up/reopenRecords.model.ts): one
// record per request, kept after the answer. The job itself only changes when
// the office approves, through the normal cancel function.
export const CANCELLATION_REQUEST_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'] as const;
export type CancellationRequestStatus = (typeof CANCELLATION_REQUEST_STATUSES)[number];

export interface ICancellationRequest extends Document {
  serviceRequestId: Types.ObjectId;
  reason: string;
  requestedBy: Types.ObjectId;
  requestedByRole: string;
  requestedAt: Date;
  status: CancellationRequestStatus;
  reviewedBy?: Types.ObjectId;
  reviewedAt?: Date;
  decisionNote?: string;
}

const cancellationRequestSchema = new Schema<ICancellationRequest>({
  serviceRequestId: { type: Schema.Types.ObjectId, ref: 'ServiceRequest', required: true },
  reason: { type: String, required: true, trim: true, maxlength: 500 },
  requestedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  requestedByRole: { type: String, required: true },
  requestedAt: { type: Date, default: Date.now },
  status: { type: String, enum: CANCELLATION_REQUEST_STATUSES, default: 'PENDING' },
  reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  reviewedAt: { type: Date },
  decisionNote: { type: String, trim: true, maxlength: 500 },
});

// One open request per job, however many times the button is pressed.
cancellationRequestSchema.index({ serviceRequestId: 1 }, { name: 'one_open_request_per_job', unique: true, partialFilterExpression: { status: 'PENDING' } });
cancellationRequestSchema.index({ serviceRequestId: 1, requestedAt: -1 });
cancellationRequestSchema.index({ status: 1, requestedAt: -1 });

export const CancellationRequestModel = model<ICancellationRequest>('CancellationRequest', cancellationRequestSchema);
