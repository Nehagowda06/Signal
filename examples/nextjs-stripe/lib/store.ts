// Stands in for your database. Replace these with your real writes, and let them THROW when a write fails.
// Real apps: make "already processed" a unique constraint on the event id, written in the same transaction
// (a serverless function keeps nothing in memory between instances).
const processed = new Set<string>();
const accounts = new Map<string, object>();

function write(customer: string, change: object): void {
  // Demo switch: a write for this customer fails, so you can see a failure in Signal.
  if (customer === 'cus_fail' || process.env.SIMULATE_FAILURE === 'true') throw new Error('simulated write failure');
  accounts.set(customer, { ...accounts.get(customer), ...change });
}

export const alreadyProcessed = (eventId: string): boolean => processed.has(eventId);
export const markProcessed = (eventId: string): void => { processed.add(eventId); };
export const applyPayment = (customer: string): void => { write(customer, { paid: true }); };
export const flagPaymentFailed = (customer: string): void => { write(customer, { paid: false }); };
export const syncSubscription = (customer: string, status: string): void => { write(customer, { plan: status }); };
