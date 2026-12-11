import type { Clock } from './clock';
import type { EmailMessage, EmailSender, EmailSendResult } from './email';

export class FakeClock implements Clock {
  private current: number;

  constructor(start: Date | string = '2026-01-01T00:00:00Z') {
    this.current = new Date(start).getTime();
  }

  now(): Date {
    return new Date(this.current);
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

/** Fake email sink: records instead of sending. */
export class FakeEmailSender implements EmailSender {
  readonly sent: EmailMessage[] = [];

  send(message: EmailMessage): Promise<EmailSendResult> {
    this.sent.push(message);
    return Promise.resolve({ providerId: `fake-${this.sent.length}` });
  }
}
