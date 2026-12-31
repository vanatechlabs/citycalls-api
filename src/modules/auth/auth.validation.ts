import { z } from 'zod';

// 'customer': a staff number gets a customer session for personal bookings
// instead of its staff role (lib/customerPersona). 'vendor': only technicians
// and vendors get in, and an unknown number never becomes a customer.
const signInApp = z.enum(['customer', 'vendor']);

export const loginSchema = z.object({
  identifier: z.string().min(3, 'Enter your username, email or mobile number'),
  password: z.string().min(1, 'Password is required'),
  deviceName: z.string().trim().min(1).max(120).optional(),
  app: signInApp.optional(),
});

export const refreshSchema = z.object({
  refreshToken: z.string().min(1, 'Refresh token is required'),
  deviceName: z.string().trim().min(1).max(120).optional(),
});

export const otpRequestSchema = z.object({
  mobile: z.string().min(10, 'Enter a valid mobile number'),
  app: signInApp.optional(),
});

export const otpVerifySchema = z.object({
  mobile: z.string().min(10, 'Enter a valid mobile number'),
  otp: z.string().length(6, 'Enter the 6-digit OTP'),
  deviceName: z.string().trim().min(1).max(120).optional(),
  app: signInApp.optional(),
});

export const passwordResetRequestSchema = z.object({
  identifier: z.string().min(3, 'Enter an email or mobile number'),
});

export const passwordResetSchema = z.object({
  token: z.string().min(1, 'Reset token is required'),
  newPassword: z.string().min(8, 'Password must be at least 8 characters'),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type RefreshInput = z.infer<typeof refreshSchema>;
export type OtpRequestInput = z.infer<typeof otpRequestSchema>;
export type OtpVerifyInput = z.infer<typeof otpVerifySchema>;
export type PasswordResetRequestInput = z.infer<typeof passwordResetRequestSchema>;
export type PasswordResetInput = z.infer<typeof passwordResetSchema>;

// Push token for accounts with no Employee/Customer record of their own
// (vendor staff on the vendor mobile app).
export const fcmTokenSchema = z.object({
  token: z.string().trim().min(1).max(4096),
});
export type FcmTokenInput = z.infer<typeof fcmTokenSchema>;

export const testPushSchema = z.object({
  token: z.string().trim().min(1).max(4096).optional(),
});
export type TestPushInput = z.infer<typeof testPushSchema>;
