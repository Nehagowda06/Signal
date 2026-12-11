export const project = { id: 'preview_project', name: 'Preview project', env: 'test', region: '—' };

export const events = [
  { id: 'evt_8f2a91', provider: 'Stripe', type: 'checkout.session.completed', status: 'Processed', code: 200, time: '14:38:12', ago: '2 min ago', duration: 182, endpoint: '/api/webhooks/stripe', attempt: 1, signature: 'Valid', detail: 'Checkout session successfully linked to the customer and subscription.', requestId: 'req_2f81a9', response: '200 OK', env: 'Production' },
  { id: 'evt_8f2a90', provider: 'Stripe', type: 'invoice.payment_failed', status: 'Failed', code: 500, time: '14:32:48', ago: '8 min ago', duration: 1240, endpoint: '/api/webhooks/stripe', attempt: 3, signature: 'Valid', detail: 'Subscription update failed: customer record was not found.', requestId: 'req_2f81a8', response: '500 Internal Server Error', env: 'Production' },
  { id: 'evt_8f2a89', provider: 'Resend', type: 'email.bounced', status: 'Processed', code: 200, time: '14:26:03', ago: '14 min ago', duration: 96, endpoint: '/api/webhooks/resend', attempt: 1, signature: 'Valid', detail: 'Bounce event recorded and contact suppression updated.', requestId: 'req_2f81a7', response: '200 OK', env: 'Production' },
  { id: 'evt_8f2a88', provider: 'Stripe', type: 'customer.subscription.updated', status: 'Duplicate', code: 200, time: '14:19:31', ago: '21 min ago', duration: 54, endpoint: '/api/webhooks/stripe', attempt: 1, signature: 'Valid', detail: 'Event ID was already processed. The application idempotency guard prevented a second write.', requestId: 'req_2f81a6', response: '200 OK', env: 'Production' },
  { id: 'evt_8f2a87', provider: 'GitHub', type: 'push', status: 'Processed', code: 202, time: '14:02:11', ago: '38 min ago', duration: 210, endpoint: '/api/webhooks/github', attempt: 1, signature: 'Valid', detail: 'Push event accepted and deployment hook queued.', requestId: 'req_2f81a5', response: '202 Accepted', env: 'Production' },
  { id: 'evt_8f2a86', provider: 'Stripe', type: 'payment_intent.succeeded', status: 'Processed', code: 200, time: '13:48:54', ago: '52 min ago', duration: 176, endpoint: '/api/webhooks/stripe', attempt: 1, signature: 'Valid', detail: 'Payment confirmation handled successfully.', requestId: 'req_2f81a4', response: '200 OK', env: 'Production' },
  { id: 'evt_8f2a85', provider: 'Resend', type: 'email.delivered', status: 'Processed', code: 200, time: '13:41:29', ago: '1 hr ago', duration: 82, endpoint: '/api/webhooks/resend', attempt: 1, signature: 'Valid', detail: 'Delivery status synchronized with the application.', requestId: 'req_2f81a3', response: '200 OK', env: 'Production' },
  { id: 'evt_8f2a84', provider: 'Stripe', type: 'invoice.paid', status: 'Failed', code: 504, time: '13:22:06', ago: '1 hr ago', duration: 890, endpoint: '/api/webhooks/stripe', attempt: 2, signature: 'Valid', detail: 'Database write timed out after webhook receipt.', requestId: 'req_2f81a2', response: '504 Gateway Timeout', env: 'Production' },
  { id: 'evt_8f2a83', provider: 'GitHub', type: 'deployment_status', status: 'Processed', code: 200, time: '13:08:44', ago: '1 hr ago', duration: 118, endpoint: '/api/webhooks/github', attempt: 1, signature: 'Valid', detail: 'Deployment state captured and saved.', requestId: 'req_2f81a1', response: '200 OK', env: 'Production' },
  { id: 'evt_8f2a82', provider: 'Stripe', type: 'customer.updated', status: 'Processed', code: 200, time: '12:56:10', ago: '2 hr ago', duration: 145, endpoint: '/api/webhooks/stripe', attempt: 1, signature: 'Valid', detail: 'Customer profile synchronized.', requestId: 'req_2f81a0', response: '200 OK', env: 'Production' }
];

export const checks = [
  { id: 'chk_01', name: 'Production API', url: 'https://api.acme.studio/health', method: 'GET', status: 'Operational', latency: 142, uptime: '99.98%', region: 'Virginia, US', interval: '1 min', last: '18 sec ago', expected: '200' },
  { id: 'chk_02', name: 'Stripe webhook route', url: 'https://acme.studio/api/webhooks/stripe', method: 'GET', status: 'Degraded', latency: 890, uptime: '98.42%', region: 'Virginia, US', interval: '1 min', last: '24 sec ago', expected: '200' },
  { id: 'chk_03', name: 'Authentication service', url: 'https://auth.acme.studio/health', method: 'GET', status: 'Operational', latency: 86, uptime: '100%', region: 'Frankfurt, DE', interval: '5 min', last: '1 min ago', expected: '200' },
  { id: 'chk_04', name: 'Public documentation', url: 'https://docs.acme.studio', method: 'GET', status: 'Operational', latency: 214, uptime: '99.91%', region: 'Singapore, SG', interval: '5 min', last: '2 min ago', expected: '200' }
];

export const incidents = [
  { id: 'INC-2048', title: 'Stripe webhook processing failures', severity: 'Critical', status: 'Investigating', started: 'Today, 14:32', impact: '12 events affected', description: 'Webhook events are reaching the application, but a downstream customer lookup is failing before the subscription update completes.', events: 12, source: 'Stripe', route: '/api/webhooks/stripe' },
  { id: 'INC-2047', title: 'Elevated latency on billing API', severity: 'Warning', status: 'Monitoring', started: 'Today, 11:08', impact: 'Response time +640ms', description: 'The billing endpoint is responding slower than its configured threshold. Recent checks show gradual recovery.', events: 4, source: 'API check', route: '/api/billing' },
  { id: 'INC-2044', title: 'Resend callback arrived late', severity: 'Info', status: 'Resolved', started: 'Yesterday, 17:40', impact: '3 callbacks delayed', description: 'Provider callbacks arrived later than expected but were eventually processed.', events: 3, source: 'Resend', route: '/api/webhooks/resend' }
];

export const volume = [6, 8, 9, 7, 11, 13, 8, 14, 12, 10, 16, 14, 18, 12, 10, 15, 21, 17, 13, 11, 18, 22, 15, 12, 14, 20, 17, 23, 16, 12, 18, 15, 20, 14, 10, 19, 17, 13, 18, 22, 16, 13, 19, 14, 12, 18, 16, 21, 14, 11, 17, 13, 19, 15, 12, 17, 21, 15, 11, 18];

export const integrations = [
  { name: 'Stripe', mark: 'S', color: '#635bff', category: 'Payments', connected: true, description: 'Payment and subscription events' },
  { name: 'Supabase', mark: 'S', color: '#3ecf8e', category: 'Backend', connected: true, description: 'Edge Functions and database events' },
  { name: 'Resend', mark: 'R', color: '#111111', category: 'Email', connected: true, description: 'Email delivery callbacks' },
  { name: 'GitHub', mark: '⌘', color: '#24292f', category: 'Developer tools', connected: false, description: 'Repository and deployment events' },
  { name: 'Vercel', mark: '▲', color: '#111111', category: 'Deployment', connected: false, description: 'Deployment and function signals' },
  { name: 'Custom webhook', mark: '{}', color: '#2455d6', category: 'Custom', connected: false, description: 'Any signed HTTP webhook source' }
];

export const overviewMetrics = {
  eventsReceived: 12486, eventsChange: '12.8%', successRate: '99.2%', successChange: '0.4%',
  failedHandlers: 16, newFailures: 2, avgProcessingMs: 184, totalEvents: 12486,
  degradedChecks: 1, lastIngested: '18 sec ago'
};
