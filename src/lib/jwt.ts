import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { Role } from '../modules/users/users.types';

export interface AccessTokenPayload {
  sub: string; // userId
  role: Role;
  branchId?: string;
  subBranchId?: string;
  teamId?: string;
  vendorId?: string;
  employeeId?: string;
  // Set on sessions signed in from the customer app by a staff number: the
  // token acts as a plain CUSTOMER (lib/customerPersona).
  persona?: 'CUSTOMER';
  // Never signed: set on each request by authMiddleware for technician-role
  // staff given a menu that assigns jobs (lib/menuGrants assignsAsOffice).
  officeAssigner?: boolean;
}

export interface RefreshTokenPayload {
  sub: string;
  sessionId: string;
}

export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, env.jwtAccessSecret, { expiresIn: env.jwtAccessExpiresIn as jwt.SignOptions['expiresIn'] });
}

export function signRefreshToken(payload: RefreshTokenPayload): string {
  return jwt.sign(payload, env.jwtRefreshSecret, { expiresIn: env.jwtRefreshExpiresIn as jwt.SignOptions['expiresIn'] });
}

export function verifyAccessToken(token: string): AccessTokenPayload {
  return jwt.verify(token, env.jwtAccessSecret) as AccessTokenPayload;
}

export function verifyRefreshToken(token: string): RefreshTokenPayload {
  return jwt.verify(token, env.jwtRefreshSecret) as RefreshTokenPayload;
}
