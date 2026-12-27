// Pages Router: the same monitoring for the older (req, res) handlers.
import { createMonitor } from '@signal-sdk/monitor';
import type { NextApiRequest, NextApiResponse } from 'next';

const monitor = createMonitor({ getEnv: (name) => process.env[name] });

export default monitor.nodeRoute({ name: '/api/legacy' }, (req: NextApiRequest, res: NextApiResponse) => {
  if (req.query.fail) res.status(500).json({ error: 'failed' });
  else res.status(200).json({ ok: true });
});
