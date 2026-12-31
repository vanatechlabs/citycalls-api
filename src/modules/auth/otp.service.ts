import crypto from 'crypto';
import { env } from '../../config/env';
import { trigger } from '../../lib/notifications';
import { OtpModel } from './otp.model';

// One-time codes for signing in and for confirming new bank details. A code
// is only good for the thing it was asked for.
export type OtpPurpose = 'LOGIN' | 'BANK_CHANGE';
const VALID_MS = 5 * 60 * 1000; // per docs/17 §4
const MAX_TRIES = 5;

const hash = (otp: string) => crypto.createHash('sha256').update(otp).digest('hex');

export async function sendOtp(mobile: string, purpose: OtpPurpose): Promise<void> {
  const otp = crypto.randomInt(100000, 1000000).toString();
  await OtpModel.create({ mobile, purpose, otpHash: hash(otp), expiresAt: new Date(Date.now() + VALID_MS) });
  // The same approved message for both: it only says "your code is …".
  await trigger('OTP_LOGIN', { recipient: { mobile }, variables: { otp } });
  if (env.nodeEnv !== 'production') {
    console.log(`[dev] OTP for ${mobile}: ${otp}`);
  }
}

/** Uses the code up when it is right. */
export async function checkOtp(mobile: string, otp: string, purpose: OtpPurpose): Promise<'OK' | 'EXPIRED' | 'TOO_MANY' | 'WRONG'> {
  const latest = await OtpModel.findOne({ mobile, purpose }).sort({ createdAt: -1 });
  if (!latest || latest.verified || latest.expiresAt < new Date()) return 'EXPIRED';
  // Counted before it is compared, in one step: many guesses at the same moment still get five tries together.
  const record = await OtpModel.findOneAndUpdate({ _id: latest._id, verified: false, attempts: { $lt: MAX_TRIES } }, { $inc: { attempts: 1 } }, { new: true });
  if (!record) return 'TOO_MANY';
  if (record.otpHash !== hash(otp)) return 'WRONG';
  const used = await OtpModel.updateOne({ _id: record._id, verified: false }, { $set: { verified: true } });
  return used.modifiedCount ? 'OK' : 'EXPIRED';
}
