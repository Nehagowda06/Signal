import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { DeliveryDetail, DeliveryTable } from '../src/components/console/Deliveries';
import { IncidentCard, IncidentGuide } from '../src/components/console/Incidents';
import { ErrorState, QuotaBanner, UndeliveredBanner } from '../src/components/console/States';

const HOSTILE = '<img src=x onerror=alert(1)></b><script>alert(2)</script>"\'javascript:alert(3)';
const at = '2026-06-01T12:00:00Z';

const delivery = {
  deliveryId: HOSTILE, provider: HOSTILE, eventId: HOSTILE, eventType: HOSTILE, signature: 'valid', outcome: 'failed',
  httpStatusReturned: 500, durationMs: 5, errorCode: HOSTILE, errorClass: HOSTILE, receivedAt: at,
  flags: { synthetic: true, conflict: true, envMismatch: true, clockSuspect: true },
};
const detail = {
  ...delivery, rejectReason: HOSTILE, errorMessage: HOSTILE, incidents: [],
  steps: [{ name: HOSTILE, ok: false, ms: 1, code: HOSTILE }],
  calls: [{ seq: 1, method: HOSTILE, host: HOSTILE, status: 500, ms: 1, timeoutSet: false, outcome: HOSTILE }],
  relatedDeliveries: [delivery],
};
const incident = {
  id: 'i', kind: 'failed', subjectKey: HOSTILE, severity: 'high', status: 'open', basis: 'evidence', occurrenceCount: 2, firstSeenAt: at, lastSeenAt: at,
  fix: { code: 'PROC_UNHANDLED', title: HOSTILE },
  guide: { code: 'PROC_UNHANDLED', title: HOSTILE, observed: HOSTILE, causes: [HOSTILE], steps: [HOSTILE], evidence: [{ key: 'k', label: HOSTILE, value: HOSTILE }] },
};

/** Everything React wrote as markup: the hostile text must never become an element or an attribute. */
function expectInert(element) {
  const html = renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
  expect(html).toContain('&lt;script&gt;');
  // Only real tags matter: the same words inside escaped text are harmless.
  expect(html).not.toMatch(/<script|<img|<[a-z][^<>]*\son\w+=|<[a-z][^<>]*(href|src)="javascript:/i);
  return html;
}

describe('stored strings render inert (XSS)', () => {
  it('event list', () => { expectInert(<DeliveryTable items={[delivery]} selectedId={null} onSelect={() => {}}/>); });
  it('event detail: steps, calls, errors', () => { expectInert(<DeliveryDetail detail={detail}/>); });
  it('incident card', () => { expectInert(<IncidentCard incident={incident} onOpen={() => {}} onResolve={() => {}}/>); });
  it('incident explanation + evidence', () => { expectInert(<IncidentGuide incident={incident}/>); });
  it('error text from the API', () => { expectInert(<ErrorState error={{ message: HOSTILE, requestId: HOSTILE }}/>); });

  it('no component uses a raw HTML sink', () => {
    const root = fileURLToPath(new URL('../src', import.meta.url));
    const files = readdirSync(root, { recursive: true }).filter(name => /\.(jsx?|tsx?)$/.test(name));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      expect(readFileSync(`${root}/${file}`, 'utf8'), file).not.toMatch(/dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|\beval\(|new Function\(/);
    }
  });
});

describe('banners (never silent)', () => {
  const usage = { deliveries: 10, deliveriesLimit: 1000, quotaHits: 0, rejectedRecords: 0 };
  const render = element => renderToStaticMarkup(element);
  const overview = extra => ({ usageToday: { ...usage, ...extra.usage }, sdk: { dropped: extra.dropped ?? 0 } });

  it('quota: nothing when healthy; says so when near, full, rejecting or dropping', () => {
    expect(render(<QuotaBanner overview={overview({})}/>)).toBe('');
    expect(render(<QuotaBanner overview={overview({ usage: { deliveries: 800 } })}/>)).toContain('quota almost used');
    expect(render(<QuotaBanner overview={overview({ usage: { quotaHits: 3 } })}/>)).toContain('3 requests were turned away');
    expect(render(<QuotaBanner overview={overview({ usage: { rejectedRecords: 2 } })}/>)).toContain('2 records did not match');
    expect(render(<QuotaBanner overview={overview({ dropped: 7 })}/>)).toContain('7 records it could not keep');
  });

  it('undelivered alert: shown for a week, with the reason', () => {
    const item = { kind: 'monitor_down', environment: 'live', reason: 'address_suppressed', failedAt: at };
    const now = Date.parse(at) + 86_400_000;
    expect(render(<UndeliveredBanner items={[item]} now={now}/>)).toContain('bounced or complained');
    expect(render(<UndeliveredBanner items={[{ ...item, reason: 'send_failed' }]} now={now}/>)).toContain('sending failed');
    expect(render(<UndeliveredBanner items={[item]} now={now + 8 * 86_400_000}/>)).toBe('');
    expect(render(<UndeliveredBanner items={[]} now={now}/>)).toBe('');
  });
});
