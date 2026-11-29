import { z } from 'zod';
import type { BackupJob } from '../alexandrie/types.js';
import { defineTool, ok } from './registry.js';

const jobId = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\w-]+$/, 'invalid job id');

function formatJob(job: BackupJob) {
  return {
    job_id: job.id,
    status: job.status,
    progress: job.progress,
    message: job.message,
    download_url: job.download_url ?? null,
    error: job.error ?? null,
    created_at: job.created_at,
    expires_at: job.expires_at ?? null,
  };
}

export const startBackup = defineTool({
  name: 'alexandrie_start_backup',
  title: 'Start backup export',
  description:
    'Starts an asynchronous ZIP backup of the account\'s knowledge base. Poll alexandrie_get_backup_status with the returned job_id until status is "completed" to get a (temporary) download URL.',
  toolset: 'backup',
  kind: 'write',
  input: {
    include_documents: z.boolean().default(true),
    include_files: z.boolean().default(true),
    include_metadata: z.boolean().default(true),
    include_settings: z.boolean().default(true),
  },
  handler: async (args, ctx, { signal }) => {
    const res = await ctx.client.post<{ job_id: string }>('/backup', { json: args, signal });
    return ok({ job_id: res.job_id, status: 'pending' }, 'Backup started.');
  },
});

export const getBackupStatus = defineTool({
  name: 'alexandrie_get_backup_status',
  title: 'Get backup status',
  description: 'Returns progress of a backup job and the download URL once completed.',
  toolset: 'backup',
  kind: 'read',
  input: { job_id: jobId },
  handler: async (args, ctx, { signal }) => {
    const job = await ctx.client.get<BackupJob>(`/backup/${encodeURIComponent(args.job_id)}`, { signal });
    return ok(formatJob(job));
  },
});

export const cancelBackup = defineTool({
  name: 'alexandrie_cancel_backup',
  title: 'Cancel backup',
  description: 'Cancels a running backup job started with alexandrie_start_backup.',
  toolset: 'backup',
  kind: 'write',
  idempotent: true,
  input: { job_id: jobId },
  handler: async (args, ctx, { signal }) => {
    await ctx.client.delete(`/backup/${encodeURIComponent(args.job_id)}`, { signal });
    return ok({ job_id: args.job_id, cancelled: true }, 'Backup cancelled.');
  },
});

export const backupTools = [startBackup, getBackupStatus, cancelBackup];
