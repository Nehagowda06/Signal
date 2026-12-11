// Internal CLI (operators only; no network, direct DB as worker_core): `jobs dead` | `jobs replay <job-id>`.
import { assertSafeDb, createPool, listDeadJobs, replayJob } from '@signal/db';
import { systemClock } from '@signal/shared';
import { loadWorkerConfig } from '../config';

const config = loadWorkerConfig();
if (config.appEnv !== 'production') assertSafeDb(config.databaseUrl, { appEnv: config.appEnv, allowedHosts: config.dbAllowedHosts });
const pool = createPool({
  connectionString: config.databaseUrl, max: 2, connectTimeoutMs: config.dbConnectTimeoutMs, applicationName: 'worker_core_cli',
  onError: (err) => { process.stderr.write(`db error: ${err.message}\n`); },
});

const [cmd, arg] = process.argv.slice(2);
try {
  if (cmd === 'dead') {
    for (let after: { deadAt: Date; id: string } | undefined; ;) {
      const page = await listDeadJobs(pool, { limit: 100, ...(after ? { after } : {}) });
      for (const j of page) process.stdout.write(`${j.id}\t${j.queue}\tproject=${j.projectId}\tattempts=${String(j.attempts)}\tdead_at=${j.deadAt.toISOString()}\t${j.lastError ?? ''}\n`);
      const last = page.at(-1);
      if (page.length < 100 || !last) break;
      after = { deadAt: last.deadAt, id: last.id };
    }
  } else if (cmd === 'replay' && arg !== undefined) {
    process.stdout.write(`${await replayJob(pool, arg, systemClock.now())}\n`);
  } else {
    process.stderr.write('usage: jobs dead | jobs replay <job-id>\n');
    process.exitCode = 2;
  }
} finally {
  await pool.end();
}
