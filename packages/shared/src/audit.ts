// Audit actions defined once. Later phases append (api_key.*, recipient.*, setting.*, project.*).
export const AUDIT_ACTIONS = ['user.first_seen', 'api_key.create', 'api_key.revoke', 'project.update', 'project.delete', 'recipient.add', 'recipient.remove', 'recipient.resend', 'setting.alert_rule', 'alert.test', 'monitor.create', 'monitor.update', 'monitor.delete', 'step_rule.put', 'step_rule.delete', 'incident.acknowledge', 'incident.resolve', 'account.delete'] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
