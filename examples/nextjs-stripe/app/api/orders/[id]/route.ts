// An ordinary API route, monitored by Signal: failing, slow and unfinished requests show under API checks → API routes.
import { after } from 'next/server';
import { createMonitor } from '@signal-sdk/monitor';

const monitor = createMonitor({ getEnv: (name) => process.env[name], waitUntil: (promise) => after(promise) });

export const maxDuration = 30;

// name = the route as declared, never the real address: ids stay in your app. maxDurationSeconds repeats the limit above.
export const GET = monitor.route({ name: '/api/orders/[id]', shape: true, maxDurationSeconds: 30 }, async (_request: Request, context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  // Demo switches, so you can see each kind of answer in Signal.
  if (id === 'crash') throw new Error('order lookup failed');
  if (id === 'missing') return Response.json({ error: 'not found' }, { status: 404 });
  if (id === 'stream') {
    const parts = ['one ', 'two ', 'three'];
    return new Response(new ReadableStream({ pull(controller) { const part = parts.shift(); if (part) controller.enqueue(new TextEncoder().encode(part)); else controller.close(); } }));
  }
  return Response.json({ id, status: 'shipped' });
});
