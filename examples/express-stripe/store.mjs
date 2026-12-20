// Stands in for your database. Replace these with your real writes, and let them THROW when a write fails.
// Real apps: make "already processed" a unique constraint on the event id, written in the same transaction.
const processed = new Set();
const accounts = new Map();

const write = (customer, change) => {
  // Demo switch: a write for this customer fails, so you can see a failure in Signal.
  if (customer === 'cus_fail' || process.env.SIMULATE_FAILURE === 'true') throw new Error('simulated write failure');
  accounts.set(customer, { ...accounts.get(customer), ...change });
};

export const alreadyProcessed = (eventId) => processed.has(eventId);
export const markProcessed = (eventId) => { processed.add(eventId); };
export const applyPayment = (invoice) => write(invoice.customer, { paid: true });
export const flagPaymentFailed = (invoice) => write(invoice.customer, { paid: false });
export const recordPush = (push) => write(push.after === 'fail' ? 'cus_fail' : 'repository', { lastPush: push.after });
export const syncSubscription = (subscription) => write(subscription.customer, { plan: subscription.status });
