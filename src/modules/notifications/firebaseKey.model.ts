import { Schema, model, Document, Types } from 'mongoose';

// The Firebase service-account key a Super Admin uploads in Admin →
// Notifications, so phone pop-ups work without editing the server's env.
// One document (key: 'FIREBASE'). The JSON itself is stored encrypted
// (lib/secretBox.ts) and is never sent back to the panel; only the project,
// the service-account email and who saved it are shown.
export interface IFirebaseKey extends Document {
  key: 'FIREBASE';
  sealedJson?: string;
  projectId?: string;
  clientEmail?: string;
  privateKeyId?: string;
  savedBy?: Types.ObjectId;
  savedAt?: Date;
  removedBy?: Types.ObjectId;
  removedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const firebaseKeySchema = new Schema<IFirebaseKey>(
  {
    key: { type: String, enum: ['FIREBASE'], required: true, unique: true },
    sealedJson: { type: String },
    projectId: { type: String, trim: true },
    clientEmail: { type: String, trim: true },
    privateKeyId: { type: String, trim: true },
    savedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    savedAt: { type: Date },
    removedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    removedAt: { type: Date },
  },
  { timestamps: true, collection: 'pushcredentials' }
);

export const FirebaseKeyModel = model<IFirebaseKey>('FirebaseKey', firebaseKeySchema);
