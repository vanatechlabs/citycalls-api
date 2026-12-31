import { randomUUID } from 'crypto';
import { hostname } from 'os';
import mongoose, { Schema, model } from 'mongoose';

// Versioned data migrations, run on every start before traffic is served.
// Each one runs once per database (recorded in "_migrations"), must be safe to
// run again if it stopped half way, and never deletes business data.
export interface Migration {
  /** Never change once released, e.g. "2026-12-31-time-slots". */
  id: string;
  description: string;
  up: () => Promise<Record<string, unknown> | void>;
  /**
   * Set for ready-made content the office may want but the system works
   * without (what used to be a seed script). It doesn't run at start: a Super
   * Admin loads it with one button on the dashboard. `needed` answers false
   * when the database already has that content, so the button never shows.
   */
  starter?: { title: string; needed?: () => Promise<boolean> };
}

interface MigrationRecord {
  _id: string;
  description: string;
  status: 'RUNNING' | 'DONE' | 'FAILED';
  owner?: string;
  lockedUntil?: Date;
  startedAt?: Date;
  finishedAt?: Date;
  result?: Record<string, unknown>;
  error?: string;
}

const recordSchema = new Schema<MigrationRecord>(
  {
    _id: { type: String, required: true },
    description: String,
    status: { type: String, enum: ['RUNNING', 'DONE', 'FAILED'], required: true },
    owner: String,
    lockedUntil: Date,
    startedAt: Date,
    finishedAt: Date,
    result: Schema.Types.Mixed,
    error: String,
  },
  { versionKey: false },
);
export const MigrationModel = model<MigrationRecord>('Migration', recordSchema, '_migrations');

const LOCK_MS = 10 * 60_000;

/** Takes the migration for this process; false when it is done or another API instance has it. */
async function claim(migration: Migration, owner: string): Promise<boolean> {
  const now = new Date();
  try {
    const taken = await MigrationModel.findOneAndUpdate(
      { _id: migration.id, $or: [{ status: 'FAILED' }, { status: 'RUNNING', lockedUntil: { $lt: now } }] },
      { $set: { status: 'RUNNING', owner, description: migration.description, startedAt: now, lockedUntil: new Date(now.getTime() + LOCK_MS) }, $unset: { error: 1 } },
      { new: true, upsert: false },
    );
    if (taken) return true;
    if (await MigrationModel.exists({ _id: migration.id })) return false;
    await MigrationModel.create({ _id: migration.id, description: migration.description, status: 'RUNNING', owner, startedAt: now, lockedUntil: new Date(now.getTime() + LOCK_MS) });
    return true;
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return false;
    throw error;
  }
}

/**
 * Runs what has not run yet, in order. A failure is recorded and logged and
 * the rest still run: the API must start on old data, so code never assumes a
 * migration has finished.
 */
export async function runMigrations(migrations: Migration[]): Promise<{ done: string[]; failed: string[] }> {
  const ids = migrations.map((m) => m.id);
  if (new Set(ids).size !== ids.length) throw new Error('Two migrations share the same id');
  const owner = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;
  const done: string[] = [];
  const failed: string[] = [];
  for (const migration of migrations) {
    if (!(await claim(migration, owner))) continue;
    try {
      const result = (await migration.up()) ?? {};
      await MigrationModel.updateOne({ _id: migration.id, owner }, { $set: { status: 'DONE', finishedAt: new Date(), result }, $unset: { lockedUntil: 1 } });
      done.push(migration.id);
      console.log(`[migrations] ${migration.id} done`, JSON.stringify(result));
    } catch (error) {
      failed.push(migration.id);
      const message = error instanceof Error ? error.message : String(error);
      await MigrationModel.updateOne({ _id: migration.id, owner }, { $set: { status: 'FAILED', finishedAt: new Date(), error: message.slice(0, 1000) }, $unset: { lockedUntil: 1 } }).catch(() => undefined);
      console.error(`[migrations] ${migration.id} failed`, error);
    }
  }
  return { done, failed };
}

export interface SetupStep { id: string; title: string; state: 'WAITING' | 'RUNNING' | 'FAILED' }

/** What a Super Admin still has to press the setup button for: starter content not loaded yet, and steps that failed. */
export async function pendingSetup(migrations: Migration[]): Promise<SetupStep[]> {
  const records = new Map((await MigrationModel.find({ _id: { $in: migrations.map((m) => m.id) } }).lean()).map((r) => [r._id, r]));
  const now = Date.now();
  const steps: SetupStep[] = [];
  for (const migration of migrations) {
    const record = records.get(migration.id);
    const title = migration.starter?.title ?? migration.description;
    if (record?.status === 'DONE') continue;
    if (record?.status === 'RUNNING') {
      steps.push({ id: migration.id, title, state: (record.lockedUntil?.getTime() ?? 0) > now ? 'RUNNING' : 'WAITING' });
    } else if (record?.status === 'FAILED') {
      steps.push({ id: migration.id, title, state: 'FAILED' });
    } else if (migration.starter && (await (migration.starter.needed?.() ?? Promise.resolve(true)))) {
      steps.push({ id: migration.id, title, state: 'WAITING' });
    }
  }
  return steps;
}

/** For health checks and the deployment guide. */
export const listMigrations = () => (mongoose.connection.readyState === 1 ? MigrationModel.find().sort({ _id: 1 }).lean() : Promise.resolve([]));
