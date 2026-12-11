import React from 'react';
import { TriangleAlert } from 'lucide-react';
import { label } from '../../lib/format';
import { Button } from '../UI';

// Loading, empty, error and warning states shared by the signed-in views. Existing styles only.

export function Loading({ what = 'data' }) {
  return <div className="empty-state" role="status"><b>Loading {what}…</b></div>;
}

export function Empty({ title, children }) {
  return <div className="empty-state"><b>{title}</b>{children && <span>{children}</span>}</div>;
}

export function ErrorState({ error, onRetry }) {
  return <div className="empty-state" role="alert">
    <TriangleAlert size={20}/>
    <b>{error?.message || 'Something went wrong.'}</b>
    {error?.requestId && <span>Request id {error.requestId}</span>}
    {onRetry && <Button onClick={onRetry}>Try again</Button>}
  </div>;
}

export function Warning({ title, children }) {
  return <div className="setup-warning" role="status"><TriangleAlert size={15}/><span><b>{title}</b><small>{children}</small></span></div>;
}

/** Quota, rejected records and SDK drops: lost data is never silent. */
export function QuotaBanner({ overview }) {
  if (!overview) return null;
  const { usageToday: usage, sdk } = overview;
  const full = usage.quotaHits > 0;
  const near = usage.deliveries >= usage.deliveriesLimit * 0.8;
  return <>
    {(full || near) && <Warning title={full ? 'Daily event quota reached' : 'Daily event quota almost used'}>
      {usage.deliveries} of {usage.deliveriesLimit} events recorded today.{full ? ` ${usage.quotaHits} requests were turned away and are not shown here.` : ''}
    </Warning>}
    {usage.rejectedRecords > 0 && <Warning title="Some records were rejected today">{usage.rejectedRecords} records did not match the expected format. Update the SDK file in your app.</Warning>}
    {sdk.dropped > 0 && <Warning title="Your app dropped telemetry">The SDK reports {sdk.dropped} records it could not keep or send. Counts here may be incomplete.</Warning>}
  </>;
}

const WEEK_MS = 7 * 86_400_000;

/** P1.6: an alert mail that will never arrive must be visible in the dashboard. */
export function UndeliveredBanner({ items, now = Date.now(), action }) {
  const recent = (items ?? []).filter(item => now - new Date(item.failedAt).valueOf() < WEEK_MS);
  if (recent.length === 0) return null;
  const latest = recent[0];
  return <Warning title="An alert email was not delivered">
    {label(latest.kind)} mail{latest.environment ? ` (${latest.environment})` : ''}:{' '}
    {latest.reason === 'address_suppressed' ? 'the address bounced or complained and is blocked.' : 'sending failed.'} {action}
  </Warning>;
}
