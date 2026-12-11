# ADR 002 — Limits table + email provider (2026-12-11) — Status: PROPOSED (needs user OK)
Fills ADR 001 "TBD" rows with the defaults already in config; replaces ADR 001 "email Resend": Gmail SMTP (EmailSender interface; Resend selectable).
| Limit (config default) | Value | | Limit | Value |
|---|---|---|---|---|
| projects/user | 10 | | deliveries/day/project | 10,000 |
| ingest rate/IP, /key | 600, 1200 /min | | dashboard rate/IP, /user | 300, 600 /min |
| key create | 10 /min | | active keys/env | 2 |
| alert recipients/project | 5 | | verify mails/recipient | 3 /day |
| alert cooldown | 60 min | | alert mails/day | 50 project, 100 global |
| monitors/project | 10 | | monitor interval, timeout | ≥60 s, ≤30 s |
| retention | 30 d | | resolved incidents | 90 d |
| readiness window | 7 d | | job lag cap, heartbeat stale | 5 min, 60 s |
Change to any line = new ADR.
