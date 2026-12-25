import { createMonitor } from './packages/sdk/dist/signal-sdk.mjs';

const [kind = 'ok', id = `evt_manual_${Date.now()}`] = process.argv.slice(2);
const monitor = createMonitor({
  getEnv: (name) => process.env[name],
  delivery: 'await'
});

const event = {
  id,
  type: 'customer.subscription.created',
  livemode: kind === 'livemode'
};

const saved = { data: [{ id: 'row' }], error: null, status: 200 };

const handle = monitor.webhook({ provider: 'stripe' }, async (ctx) => {
  if (kind === 'badsig') {
    ctx.verify(() => {
      throw new Error('No signatures found matching the expected signature');
    });
  }

  if (kind !== 'unverified') ctx.verify(() => event);

  if (kind === 'hang') {
    await new Promise((done) => setTimeout(done, 3000));
    process.exit(1);
  }

  if (kind === 'fail') {
    await ctx.step('sync_subscription', async () => {
      throw new Error('manual test failure');
    });
  } else if (kind === 'zerorows') {
    ctx.db('sync_subscription', { data: [], error: null, status: 200 }, { expectRows: 1 });
  } else if (kind === 'dup') {
    ctx.skippedDuplicate();
  } else if (kind !== 'skipstep') {
    ctx.db('sync_subscription', saved, { expectRows: 1 });
  }
});

if (kind === 'ping') console.log(await monitor.ping());
else if (kind === 'test') console.log(await monitor.sendTestEvent());
else {
  if (kind === 'missingenv') console.log('missing:', await monitor.requireEnv(['SIGNAL_MANUAL_SECRET']));
  if (kind === 'envset') console.log('missing:', await monitor.requireEnv(['SIGNAL_MANUAL_SECRET'], () => 'set'));
  await handle().catch((error) => console.log('handler threw (expected for fail/badsig):', error.message));
  console.log('sent', kind, id);
}

await monitor.close();