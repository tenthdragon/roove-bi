import { parseSyncWorkerArgs, drainSyncQueue } from '../lib/sync-worker-loop';
import { hostname } from 'os';
import { loadEnvConfig } from '@next/env';
import { executeSyncJob } from '../lib/sync-job-runners';
import {
  claimNextSyncJob,
  finishClaimedJob,
  failSyncJob,
  requeueStaleSyncJobs,
} from '../lib/sync-jobs';
import { logRouteEvent } from '../lib/structured-logger';

loadEnvConfig(process.cwd());

async function processNextJob(workerId: string) {
  const job = await claimNextSyncJob(workerId);
  if (!job) return false;

  const requestId = job.request_id || job.id;
  const startedAt = Date.now();

  logRouteEvent({
    route: job.route,
    job: job.job_name,
    mode: `worker:${job.mode}`,
    status: 'start',
    request_id: requestId,
    extra: {
      job_id: job.id,
      attempt_count: job.attempt_count,
    },
  });

  let finishingPage = false;
  try {
    const result = await executeSyncJob(job);
    finishingPage = job.job_name === 'scalev_sync';
    await finishClaimedJob(job, result, Date.now() - startedAt);

    logRouteEvent({
      route: job.route,
      job: job.job_name,
      mode: `worker:${job.mode}`,
      status: result.status,
      request_id: requestId,
      duration_ms: Date.now() - startedAt,
      rows_processed: result.rowsProcessed ?? undefined,
      extra: {
        job_id: job.id,
      },
    });
  } catch (err: any) {
    const message = err instanceof Error ? err.message : String(err);
    // If the RPC response was lost the transaction may already have committed.
    // An uncommitted page stays available for the existing stale-job retry.
    if (finishingPage) throw err;
    await failSyncJob(job, message, Date.now() - startedAt);

    logRouteEvent({
      route: job.route,
      job: job.job_name,
      mode: `worker:${job.mode}`,
      status: 'failed',
      request_id: requestId,
      duration_ms: Date.now() - startedAt,
      extra: {
        job_id: job.id,
        error: message,
      },
    });
  }

  return true;
}

async function main() {
  const options = parseSyncWorkerArgs(process.argv.slice(2));
  const workerId = `${hostname()}:${process.pid}`;
  const requeued = await requeueStaleSyncJobs(options.staleAfterMinutes);

  if (requeued > 0) {
    console.warn(JSON.stringify({
      ts: new Date().toISOString(),
      worker_id: workerId,
      status: 'requeued_stale_jobs',
      count: requeued,
    }));
  }

  const processedJobs = await drainSyncQueue(options, () => processNextJob(workerId));

  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    worker_id: workerId,
    status: 'idle',
    processed_jobs: processedJobs,
  }));
}

main().catch((err: any) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({
    ts: new Date().toISOString(),
    status: 'worker_failed',
    error: message,
  }));
  process.exit(1);
});
