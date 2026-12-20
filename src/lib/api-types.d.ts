// GENERATED from docs/openapi.json by `pnpm openapi`. Do not edit.
export interface paths {
    "/v1/me": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getMe"];
        put?: never;
        post?: never;
        delete: operations["deleteMe"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/me/audit-log": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listMyAuditLog"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listProjects"];
        put?: never;
        post: operations["createProject"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getProject"];
        put?: never;
        post?: never;
        delete: operations["deleteProject"];
        options?: never;
        head?: never;
        /** @description Rename. The workflow is fixed at create. */
        patch: operations["updateProject"];
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/keys": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listApiKeys"];
        put?: never;
        post: operations["createApiKey"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/keys/{keyId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: operations["revokeApiKey"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/monitors": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listMonitors"];
        put?: never;
        post: operations["createMonitor"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/monitors/{monitorId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getMonitor"];
        put?: never;
        post?: never;
        delete: operations["deleteMonitor"];
        options?: never;
        head?: never;
        /** @description At least one field required. */
        patch: operations["updateMonitor"];
        trace?: never;
    };
    "/v1/projects/{projectId}/monitors/{monitorId}/run": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Schedules a check now; the result appears in the check history. 400: monitor disabled. 429: checked too recently. */
        post: operations["runMonitor"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/monitors/{monitorId}/checks": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listMonitorChecks"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/step-rules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listStepRules"];
        put?: never;
        /** @description Creates or replaces the rule of (provider, event type); the rule becomes user-owned. At least one step in `steps` or `anyOf`. To keep a rule off, send enabled=false. 409: the per-environment limit is reached. */
        post: operations["putStepRule"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/step-rules/{ruleId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        /** @description Removes the rule: the default returns (a starter step name seen again adds an auto rule). To keep a rule off, put it with enabled=false instead. */
        delete: operations["deleteStepRule"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/oauth-config": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getOauthConfig"];
        /** @description Creates or replaces the declared redirect settings of one environment. */
        put: operations["putOauthConfig"];
        post?: never;
        delete: operations["deleteOauthConfig"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/diagnosis": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Why webhooks may not be arriving, from Signal's own data. Computed on every call; nothing is stored. */
        get: operations["getDiagnosis"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/diagnosis/probe": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        /** @description Sets the webhook URL the endpoint check fetches (one per environment). The monitor process runs it within a minute or so; it never alerts. 400: not an allowed public URL. */
        put: operations["putDiagnosisProbe"];
        post?: never;
        delete: operations["deleteDiagnosisProbe"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/diagnosis/probe/run": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Makes the check due now. 202: only scheduled; read the diagnosis again for the result. 429 when the last result is younger than the minimum gap. */
        post: operations["runDiagnosisProbe"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/alert-recipients": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listAlertRecipients"];
        put?: never;
        post: operations["addAlertRecipient"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/alert-recipients/{recipientId}/resend": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["resendAlertVerification"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/alert-recipients/{recipientId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post?: never;
        delete: operations["removeAlertRecipient"];
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/alerts/undelivered": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listUndeliveredAlerts"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/alert-rules": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listAlertRules"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/alert-rules/{kind}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put: operations["setAlertRule"];
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/alerts/test": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["sendTestAlert"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/overview": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getOverview"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/setup": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getSetupStatus"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/readiness": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getReadiness"];
        put?: never;
        post: operations["runReadiness"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/function-settings": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listFunctionSettings"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/routes": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listRoutes"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/deliveries": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listDeliveries"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/deliveries/{deliveryId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getDelivery"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/environments/{env}/incidents": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["listIncidents"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/incidents/{incidentId}": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getIncident"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/incidents/{incidentId}/fix-prompt": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get: operations["getFixPrompt"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/incidents/{incidentId}/acknowledge": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Idempotent. */
        post: operations["acknowledgeIncident"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/projects/{projectId}/incidents/{incidentId}/resolve": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Idempotent. */
        post: operations["resolveIncident"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/ping": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        post: operations["ping"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/ingest": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Unknown fields are stripped, not rejected. A bad record is rejected on its own. */
        post: operations["ingest"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/alerts/verify": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Never changes state. */
        get: operations["showVerifyPage"];
        put?: never;
        post: operations["confirmVerify"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/alerts/mute": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /** @description Never changes state. */
        get: operations["showMutePage"];
        put?: never;
        post: operations["confirmMute"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/v1/webhooks/email": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        get?: never;
        put?: never;
        /** @description Signature verified over the raw body. */
        post: operations["emailProviderWebhook"];
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        Me: {
            /** Format: uuid */
            id: string;
            email: string | null;
        };
        Error: {
            error: {
                /** @enum {string} */
                code: "invalid_request" | "unauthenticated" | "invalid_records" | "not_found" | "payload_too_large" | "limit_reached" | "quota_exceeded" | "rate_limited" | "internal_error" | "invalid_config" | "unsafe_database" | "not_ready" | "db_unavailable" | "auth_unavailable" | "overloaded";
                message: string;
                request_id: string;
            };
        };
        /** @description One action by the caller. Strings are untrusted: render as text. */
        AuditEntry: {
            id: string;
            action: string;
            projectId: string | null;
            targetId: string | null;
            requestId: string | null;
            /** Format: date-time */
            createdAt: string;
        };
        Project: {
            /** Format: uuid */
            id: string;
            name: string;
            /** @enum {string} */
            workflow: "supabase" | "vercel" | "custom";
            /** Format: date-time */
            createdAt: string;
            environments: {
                /** Format: uuid */
                id: string;
                /** @enum {string} */
                kind: "test" | "live";
            }[];
        };
        ApiKey: {
            /** Format: uuid */
            id: string;
            label: string;
            prefix: string;
            /** Format: date-time */
            createdAt: string;
            lastUsedAt: string | null;
            revokedAt: string | null;
        };
        /** @description `secret` is returned once, here only. Never store or log it. */
        CreatedApiKey: {
            /** Format: uuid */
            id: string;
            label: string;
            prefix: string;
            /** Format: date-time */
            createdAt: string;
            lastUsedAt: string | null;
            revokedAt: string | null;
            /** @enum {string} */
            environment: "test" | "live";
            secret: string;
        };
        /** @description Stored strings are untrusted: render as text. */
        Monitor: {
            /** Format: uuid */
            id: string;
            /** @enum {string} */
            env: "test" | "live";
            name: string;
            url: string;
            intervalSeconds: number;
            timeoutMs: number;
            expectedStatus: {
                from: number;
                to: number;
            }[];
            latencyThresholdMs: number | null;
            assertions: {
                path: string;
                /** @enum {string} */
                op: "eq" | "neq" | "exists" | "absent" | "gt" | "gte" | "lt" | "lte" | "contains" | "type";
                value?: string | number | boolean | null;
            }[];
            cors?: {
                origins: string[];
                /** @enum {string} */
                method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
                headers: string[];
                credentials: boolean;
            };
            failThreshold: number;
            recoverThreshold: number;
            enabled: boolean;
            /** @enum {string} */
            state: "unknown" | "up" | "down";
            lastCheckedAt: string | null;
            lastClass: ("pass" | "fail" | "blocked_target" | "internal_error") | null;
            lastStatus: number | null;
            lastMs: number | null;
            lastErrorCode: string | null;
            /** Format: date-time */
            nextRunAt: string;
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
        };
        /** @description `actual` is untrusted text from the monitored URL: render as text. */
        MonitorCheck: {
            /** Format: uuid */
            id: string;
            /** Format: date-time */
            checkedAt: string;
            /** @enum {string} */
            class: "pass" | "fail" | "blocked_target" | "internal_error";
            status: number | null;
            ms: number | null;
            errorCode: string | null;
            bytes: number | null;
            assertions: {
                i: number;
                ok: boolean;
                actual?: string;
            }[];
            transition: ("up" | "down") | null;
        };
        /** @description A processed delivery of this event type must report every step in `steps` as ok, and one of `anyOf` when it is not empty. `source` auto = switched on by a starter step name; user = set here. `eventType` is exact or a family `prefix.*`. */
        StepRule: {
            /** Format: uuid */
            id: string;
            /** @enum {string} */
            env: "test" | "live";
            provider: string;
            eventType: string;
            steps: string[];
            anyOf: string[];
            enabled: boolean;
            /** @enum {string} */
            source: "auto" | "user";
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            updatedAt: string;
        };
        /** @description What the user declared and whether it agrees with itself. Signal never reads the sign-in provider: this is not a live verification. */
        OauthConfigState: {
            config: {
                appOrigin: string;
                redirectUris: string[];
                callbackPath?: string;
                /** Format: date-time */
                updatedAt: string;
            } | null;
            result: {
                consistent: boolean;
                originIssue: ("local_host" | "tunnel_host" | "preview_host" | "plain_http") | null;
                uris: {
                    uri: string;
                    issues: ("local_host" | "tunnel_host" | "preview_host" | "plain_http" | "other_host" | "trailing_slash" | "other_path")[];
                }[];
            } | null;
        };
        /** @description `observed` is evidence (counted by Signal); `hypotheses` are ranked guesses, best first, each with one next action. */
        Diagnosis: {
            /** Format: date-time */
            generatedAt: string;
            /** @enum {string} */
            scenario: "only_other_mode" | "never_any_event" | "events_stopped" | "all_signatures_invalid" | "all_failed" | "no_problem_seen";
            summary: string;
            observed: {
                label: string;
                value: string;
            }[];
            hypotheses: components["schemas"]["Hypothesis"][];
            notes: string[];
            cannotKnow: string[];
            probe: components["schemas"]["EndpointProbe"];
        };
        /** @description A guess that would explain what was observed. Never a finding. `confidence` ranks the guesses, it is not a probability. */
        Hypothesis: {
            /** @enum {string} */
            id: "endpoint_not_found" | "jwt_verification_on" | "endpoint_crashing" | "endpoint_unreachable" | "provider_not_sending" | "sdk_not_reporting" | "handler_not_wrapped" | "quiet_traffic" | "provider_endpoint_disabled" | "endpoint_not_in_this_mode" | "other_mode_key_used" | "env_var_missing" | "mode_mixed" | "wrong_signing_secret" | "body_modified_before_verify" | "clock_skew" | "handler_throws" | "dependency_failing" | "recent_change";
            rank: number;
            title: string;
            /** @constant */
            basis: "hypothesis";
            /** @enum {string} */
            confidence: "high" | "medium" | "low";
            evidence: string[];
            nextAction: string;
        };
        /** @description The endpoint check: one GET at the declared webhook URL. `class` is a heuristic from the status (a GET says little about a POST-only handler). `url` is customer input: show it as text. */
        EndpointProbe: {
            configured: boolean;
            url: string | null;
            /** @enum {string} */
            class: "no_probe" | "pending" | "not_judged" | "reachable" | "gateway_auth" | "not_found" | "crashing" | "unreachable" | "other";
            status: number | null;
            checkedAt: string | null;
            nextRunAt: string | null;
        };
        AlertRecipient: {
            /** Format: uuid */
            id: string;
            email: string;
            /** @enum {string} */
            status: "pending" | "verified" | "muted";
            suppressed: boolean;
            /** Format: date-time */
            createdAt: string;
            verifiedAt: string | null;
            mutedAt: string | null;
        };
        UndeliveredAlert: {
            /** Format: uuid */
            id: string;
            /** @enum {string} */
            kind: "opened" | "resolved" | "test" | "verify";
            environment: ("test" | "live") | null;
            /** Format: uuid */
            recipientId: string;
            incidentId: string | null;
            /** @enum {string} */
            reason: "send_failed" | "address_suppressed";
            /** Format: date-time */
            createdAt: string;
            /** Format: date-time */
            failedAt: string;
        };
        AlertRule: {
            /** @enum {string} */
            kind: "failed" | "signature_invalid" | "unverified" | "double_processed" | "incomplete" | "slow" | "env_mismatch" | "outbound_no_timeout" | "outbound_timeout" | "outbound_http_error" | "outbound_slow" | "monitor_down" | "payment_not_applied" | "env_var_missing" | "email_status_not_applied" | "config_url_suspect" | "env_public_secret" | "cors_misconfig" | "oauth_config_inconsistent" | "route_errors" | "route_slow" | "route_incomplete" | "auth_failure_spike" | "response_inconsistent" | "third_party_unexpected";
            enabled: boolean;
            default: boolean;
            overridden: boolean;
        };
        Overview: {
            last24h: components["schemas"]["DeliveryCounts"];
            last7d: components["schemas"]["DeliveryCounts"];
            openIncidents: {
                total: number;
                bySeverity: {
                    low: number;
                    medium: number;
                    high: number;
                };
            };
            monitors: {
                byState: {
                    unknown?: number;
                    up?: number;
                    down?: number;
                };
                down: {
                    /** Format: uuid */
                    id: string;
                    name: string;
                    lastCheckedAt: string | null;
                    lastErrorCode: string | null;
                }[];
            };
            sdk: {
                instances: number;
                dropped: number;
                retried: number;
                lastReportAt: string | null;
            };
            usageToday: {
                deliveries: number;
                strippedFields: number;
                rejectedRecords: number;
                quotaHits: number;
                eventTypeOverflow: number;
                deliveriesLimit: number;
            };
        };
        DeliveryCounts: {
            total: number;
            processed: number;
            failed: number;
            duplicate: number;
            inProgress: number;
            rejected: number;
        };
        SetupStatus: {
            activeKeys: number;
            keyLastUsedAt: string | null;
            pingSeenAt: string | null;
            firstTestEventAt: string | null;
            firstEventAt: string | null;
            lastEventAt: string | null;
            sdk: {
                instances: number;
                lastReportAt: string | null;
                version: string | null;
                runtime: string | null;
            };
        };
        /** @description `unknown` is not `pass`. `observed` is evidence; `causes` are hypotheses. */
        Readiness: {
            summary: {
                pass: number;
                fail: number;
                unknown: number;
            };
            checks: {
                /** @enum {string} */
                id: "receiving_data" | "signature_verified" | "mode_consistent" | "outbound_timeouts" | "outcomes_reported" | "no_incomplete" | "gateway_open" | "writes_allowed" | "settings_present" | "applied_once" | "public_addresses" | "routes_in_time" | "cors_allows_site" | "redirects_consistent" | "sign_in_failures" | "responses_consistent";
                title: string;
                /** @enum {string} */
                severity: "low" | "medium" | "high";
                /** @enum {string} */
                status: "pass" | "fail" | "unknown";
                checkedAt: string | null;
                evidence: {
                    key: string;
                    label: string;
                    value: string;
                }[];
                cannotKnow: string;
                code: ("SIG_INVALID" | "SIG_MISSING_HEADER" | "SIG_BODY_NOT_RAW" | "SIG_TIMESTAMP_TOLERANCE" | "SIG_UNVERIFIED" | "PROC_UNHANDLED" | "PROC_STEP_FAILED" | "PROC_DB_ERROR" | "PROC_DB_ZERO_ROWS" | "PROC_STEP_MISSING" | "PROC_INCOMPLETE" | "PROC_SLOW" | "ENV_VAR_MISSING" | "ENV_PUBLIC_PREFIX_SECRET" | "ENV_URL_SUSPECT" | "ENV_OAUTH_MISMATCH" | "DUP_DOUBLE_PROCESSED" | "ENV_MODE_MISMATCH" | "NET_NO_TIMEOUT" | "NET_TIMEOUT" | "NET_HTTP_ERROR" | "NET_SLOW" | "MON_DOWN_STATUS" | "MON_SLOW" | "MON_ASSERT_FAIL" | "MON_DNS" | "MON_TLS" | "MON_UNREACHABLE" | "MON_RESPONSE" | "MON_BLOCKED" | "MON_INTERNAL" | "MON_FAILED" | "NET_UNEXPECTED_REPLY" | "NET_HTML_REPLY" | "NET_CORS_PREFLIGHT" | "NET_CORS_ORIGIN" | "NET_CORS_CREDENTIALS" | "NET_CORS_ALLOW" | "PROC_ROUTE_ERRORS" | "PROC_ROUTE_SLOW" | "PROC_ROUTE_INCOMPLETE" | "PROC_AUTH_SPIKE" | "PROC_RESPONSE_SHAPE" | "CFG_NOT_RECEIVING" | "CFG_SIGNATURE_UNVERIFIED" | "CFG_MODE_MIXED" | "CFG_NO_TIMEOUT" | "CFG_OUTCOME_MISSING" | "CFG_INCOMPLETE" | "CFG_GATEWAY_BLOCKED" | "CFG_WRITES_BLOCKED" | "CFG_ENV_MISSING" | "CFG_NOT_IDEMPOTENT" | "CFG_ADDRESS_NOT_PUBLIC" | "CFG_ROUTE_TOO_SLOW" | "CFG_CORS_BLOCKED" | "CFG_REDIRECT_MISMATCH" | "CFG_SIGNIN_FAILING" | "CFG_RESPONSE_MIXED") | null;
                observed: string | null;
                causes: string[];
                steps: string[];
            }[];
        };
        /** @description Setting names and address host names a function reported. Never values or paths. Missing and wrong-looking first. */
        FunctionSettings: {
            items: {
                name: string;
                present: boolean;
                /** Format: date-time */
                reportedAt: string;
                missingSince: string | null;
                /** @enum {string} */
                deployEnv?: "production" | "preview" | "development" | "unknown";
            }[];
            urls: {
                label: string;
                host: string;
                /** @enum {string} */
                scheme: "http" | "https" | "other";
                /** @enum {string} */
                deployEnv: "production" | "preview" | "development" | "unknown";
                /** Format: date-time */
                reportedAt: string;
                reason: ("local_host" | "tunnel_host" | "preview_host" | "plain_http") | null;
            }[];
        };
        /** @description Route templates the app reported. p95 is an upper bound from a histogram; over=true means slower than the largest bound. */
        ApiRoutes: {
            items: {
                /** @enum {string} */
                deployEnv: "production" | "preview" | "development" | "unknown";
                method: string;
                route: string;
                requests: number;
                errors: number;
                refused: number;
                unfinished: number;
                p95: {
                    ms: number;
                    over: boolean;
                } | null;
                release: string | null;
            }[];
        };
        /** @description Stored strings are untrusted: render as text. */
        Delivery: {
            /** Format: uuid */
            deliveryId: string;
            provider: string;
            eventId: string | null;
            eventType: string | null;
            /** @enum {string} */
            signature: "valid" | "invalid" | "not_checked";
            outcome: ("failed" | "processed" | "skipped_duplicate") | null;
            httpStatusReturned: number | null;
            durationMs: number | null;
            errorCode: string | null;
            errorClass: string | null;
            flags: {
                synthetic: boolean;
                conflict: boolean;
                envMismatch: boolean;
                clockSuspect: boolean;
            };
            /** Format: date-time */
            receivedAt: string;
            /** Format: date-time */
            lastReceivedAt: string;
        };
        DeliveryDetail: {
            /** Format: uuid */
            deliveryId: string;
            provider: string;
            eventId: string | null;
            eventType: string | null;
            /** @enum {string} */
            signature: "valid" | "invalid" | "not_checked";
            outcome: ("failed" | "processed" | "skipped_duplicate") | null;
            httpStatusReturned: number | null;
            durationMs: number | null;
            errorCode: string | null;
            errorClass: string | null;
            flags: {
                synthetic: boolean;
                conflict: boolean;
                envMismatch: boolean;
                clockSuspect: boolean;
            };
            /** Format: date-time */
            receivedAt: string;
            /** Format: date-time */
            lastReceivedAt: string;
            rejectReason: string | null;
            errorMessage: string | null;
            steps: {
                name: string;
                ok: boolean;
                ms: number | null;
                rows?: number;
                code?: string;
            }[] | null;
            startedAt: string | null;
            sdk: {
                version: string | null;
                runtime: string | null;
            };
            release: string | null;
            deployEnv: string | null;
            livemode: boolean | null;
            objectType: string | null;
            objectId: string | null;
            calls: {
                seq: number;
                method: string;
                host: string;
                status: number | null;
                ms: number;
                timeoutSet: boolean;
                outcome: string;
                contentClass: string | null;
                size: number | null;
                label: string | null;
                conflict: boolean;
            }[];
            relatedDeliveries: components["schemas"]["Delivery"][];
            incidents: {
                /** Format: uuid */
                id: string;
                /** @enum {string} */
                kind: "failed" | "signature_invalid" | "unverified" | "double_processed" | "incomplete" | "slow" | "env_mismatch" | "outbound_no_timeout" | "outbound_timeout" | "outbound_http_error" | "outbound_slow" | "monitor_down" | "payment_not_applied" | "env_var_missing" | "email_status_not_applied" | "config_url_suspect" | "env_public_secret" | "cors_misconfig" | "oauth_config_inconsistent" | "route_errors" | "route_slow" | "route_incomplete" | "auth_failure_spike" | "response_inconsistent" | "third_party_unexpected";
                /** @enum {string} */
                status: "open" | "acknowledged" | "resolved";
                /** @enum {string} */
                severity: "low" | "medium" | "high";
            }[];
        };
        Incident: {
            /** Format: uuid */
            id: string;
            /** @enum {string} */
            env: "test" | "live";
            /** @enum {string} */
            kind: "failed" | "signature_invalid" | "unverified" | "double_processed" | "incomplete" | "slow" | "env_mismatch" | "outbound_no_timeout" | "outbound_timeout" | "outbound_http_error" | "outbound_slow" | "monitor_down" | "payment_not_applied" | "env_var_missing" | "email_status_not_applied" | "config_url_suspect" | "env_public_secret" | "cors_misconfig" | "oauth_config_inconsistent" | "route_errors" | "route_slow" | "route_incomplete" | "auth_failure_spike" | "response_inconsistent" | "third_party_unexpected";
            subjectKey: string;
            /** @enum {string} */
            severity: "low" | "medium" | "high";
            /** @enum {string} */
            basis: "evidence" | "hypothesis";
            /** @enum {string} */
            confidence: "low" | "medium" | "high";
            /** @enum {string} */
            status: "open" | "acknowledged" | "resolved";
            occurrenceCount: number;
            /** Format: date-time */
            firstSeenAt: string;
            /** Format: date-time */
            lastSeenAt: string;
            acknowledgedAt: string | null;
            resolvedAt: string | null;
            resolvedBy: ("auto" | "user") | null;
            previousIncidentId: string | null;
            fix: {
                /** @enum {string} */
                code: "SIG_INVALID" | "SIG_MISSING_HEADER" | "SIG_BODY_NOT_RAW" | "SIG_TIMESTAMP_TOLERANCE" | "SIG_UNVERIFIED" | "PROC_UNHANDLED" | "PROC_STEP_FAILED" | "PROC_DB_ERROR" | "PROC_DB_ZERO_ROWS" | "PROC_STEP_MISSING" | "PROC_INCOMPLETE" | "PROC_SLOW" | "ENV_VAR_MISSING" | "ENV_PUBLIC_PREFIX_SECRET" | "ENV_URL_SUSPECT" | "ENV_OAUTH_MISMATCH" | "DUP_DOUBLE_PROCESSED" | "ENV_MODE_MISMATCH" | "NET_NO_TIMEOUT" | "NET_TIMEOUT" | "NET_HTTP_ERROR" | "NET_SLOW" | "MON_DOWN_STATUS" | "MON_SLOW" | "MON_ASSERT_FAIL" | "MON_DNS" | "MON_TLS" | "MON_UNREACHABLE" | "MON_RESPONSE" | "MON_BLOCKED" | "MON_INTERNAL" | "MON_FAILED" | "NET_UNEXPECTED_REPLY" | "NET_HTML_REPLY" | "NET_CORS_PREFLIGHT" | "NET_CORS_ORIGIN" | "NET_CORS_CREDENTIALS" | "NET_CORS_ALLOW" | "PROC_ROUTE_ERRORS" | "PROC_ROUTE_SLOW" | "PROC_ROUTE_INCOMPLETE" | "PROC_AUTH_SPIKE" | "PROC_RESPONSE_SHAPE" | "CFG_NOT_RECEIVING" | "CFG_SIGNATURE_UNVERIFIED" | "CFG_MODE_MIXED" | "CFG_NO_TIMEOUT" | "CFG_OUTCOME_MISSING" | "CFG_INCOMPLETE" | "CFG_GATEWAY_BLOCKED" | "CFG_WRITES_BLOCKED" | "CFG_ENV_MISSING" | "CFG_NOT_IDEMPOTENT" | "CFG_ADDRESS_NOT_PUBLIC" | "CFG_ROUTE_TOO_SLOW" | "CFG_CORS_BLOCKED" | "CFG_REDIRECT_MISMATCH" | "CFG_SIGNIN_FAILING" | "CFG_RESPONSE_MIXED";
                title: string;
                generic: boolean;
            };
        };
        /** @description `guide.observed` is evidence; `guide.causes` are hypotheses. Evidence values are untrusted. */
        IncidentDetail: {
            /** Format: uuid */
            id: string;
            /** @enum {string} */
            env: "test" | "live";
            /** @enum {string} */
            kind: "failed" | "signature_invalid" | "unverified" | "double_processed" | "incomplete" | "slow" | "env_mismatch" | "outbound_no_timeout" | "outbound_timeout" | "outbound_http_error" | "outbound_slow" | "monitor_down" | "payment_not_applied" | "env_var_missing" | "email_status_not_applied" | "config_url_suspect" | "env_public_secret" | "cors_misconfig" | "oauth_config_inconsistent" | "route_errors" | "route_slow" | "route_incomplete" | "auth_failure_spike" | "response_inconsistent" | "third_party_unexpected";
            subjectKey: string;
            /** @enum {string} */
            severity: "low" | "medium" | "high";
            /** @enum {string} */
            basis: "evidence" | "hypothesis";
            /** @enum {string} */
            confidence: "low" | "medium" | "high";
            /** @enum {string} */
            status: "open" | "acknowledged" | "resolved";
            occurrenceCount: number;
            /** Format: date-time */
            firstSeenAt: string;
            /** Format: date-time */
            lastSeenAt: string;
            acknowledgedAt: string | null;
            resolvedAt: string | null;
            resolvedBy: ("auto" | "user") | null;
            previousIncidentId: string | null;
            fix: {
                /** @enum {string} */
                code: "SIG_INVALID" | "SIG_MISSING_HEADER" | "SIG_BODY_NOT_RAW" | "SIG_TIMESTAMP_TOLERANCE" | "SIG_UNVERIFIED" | "PROC_UNHANDLED" | "PROC_STEP_FAILED" | "PROC_DB_ERROR" | "PROC_DB_ZERO_ROWS" | "PROC_STEP_MISSING" | "PROC_INCOMPLETE" | "PROC_SLOW" | "ENV_VAR_MISSING" | "ENV_PUBLIC_PREFIX_SECRET" | "ENV_URL_SUSPECT" | "ENV_OAUTH_MISMATCH" | "DUP_DOUBLE_PROCESSED" | "ENV_MODE_MISMATCH" | "NET_NO_TIMEOUT" | "NET_TIMEOUT" | "NET_HTTP_ERROR" | "NET_SLOW" | "MON_DOWN_STATUS" | "MON_SLOW" | "MON_ASSERT_FAIL" | "MON_DNS" | "MON_TLS" | "MON_UNREACHABLE" | "MON_RESPONSE" | "MON_BLOCKED" | "MON_INTERNAL" | "MON_FAILED" | "NET_UNEXPECTED_REPLY" | "NET_HTML_REPLY" | "NET_CORS_PREFLIGHT" | "NET_CORS_ORIGIN" | "NET_CORS_CREDENTIALS" | "NET_CORS_ALLOW" | "PROC_ROUTE_ERRORS" | "PROC_ROUTE_SLOW" | "PROC_ROUTE_INCOMPLETE" | "PROC_AUTH_SPIKE" | "PROC_RESPONSE_SHAPE" | "CFG_NOT_RECEIVING" | "CFG_SIGNATURE_UNVERIFIED" | "CFG_MODE_MIXED" | "CFG_NO_TIMEOUT" | "CFG_OUTCOME_MISSING" | "CFG_INCOMPLETE" | "CFG_GATEWAY_BLOCKED" | "CFG_WRITES_BLOCKED" | "CFG_ENV_MISSING" | "CFG_NOT_IDEMPOTENT" | "CFG_ADDRESS_NOT_PUBLIC" | "CFG_ROUTE_TOO_SLOW" | "CFG_CORS_BLOCKED" | "CFG_REDIRECT_MISMATCH" | "CFG_SIGNIN_FAILING" | "CFG_RESPONSE_MIXED";
                title: string;
                generic: boolean;
            };
            guide: {
                catalogVersion: number;
                /** @enum {string} */
                code: "SIG_INVALID" | "SIG_MISSING_HEADER" | "SIG_BODY_NOT_RAW" | "SIG_TIMESTAMP_TOLERANCE" | "SIG_UNVERIFIED" | "PROC_UNHANDLED" | "PROC_STEP_FAILED" | "PROC_DB_ERROR" | "PROC_DB_ZERO_ROWS" | "PROC_STEP_MISSING" | "PROC_INCOMPLETE" | "PROC_SLOW" | "ENV_VAR_MISSING" | "ENV_PUBLIC_PREFIX_SECRET" | "ENV_URL_SUSPECT" | "ENV_OAUTH_MISMATCH" | "DUP_DOUBLE_PROCESSED" | "ENV_MODE_MISMATCH" | "NET_NO_TIMEOUT" | "NET_TIMEOUT" | "NET_HTTP_ERROR" | "NET_SLOW" | "MON_DOWN_STATUS" | "MON_SLOW" | "MON_ASSERT_FAIL" | "MON_DNS" | "MON_TLS" | "MON_UNREACHABLE" | "MON_RESPONSE" | "MON_BLOCKED" | "MON_INTERNAL" | "MON_FAILED" | "NET_UNEXPECTED_REPLY" | "NET_HTML_REPLY" | "NET_CORS_PREFLIGHT" | "NET_CORS_ORIGIN" | "NET_CORS_CREDENTIALS" | "NET_CORS_ALLOW" | "PROC_ROUTE_ERRORS" | "PROC_ROUTE_SLOW" | "PROC_ROUTE_INCOMPLETE" | "PROC_AUTH_SPIKE" | "PROC_RESPONSE_SHAPE" | "CFG_NOT_RECEIVING" | "CFG_SIGNATURE_UNVERIFIED" | "CFG_MODE_MIXED" | "CFG_NO_TIMEOUT" | "CFG_OUTCOME_MISSING" | "CFG_INCOMPLETE" | "CFG_GATEWAY_BLOCKED" | "CFG_WRITES_BLOCKED" | "CFG_ENV_MISSING" | "CFG_NOT_IDEMPOTENT" | "CFG_ADDRESS_NOT_PUBLIC" | "CFG_ROUTE_TOO_SLOW" | "CFG_CORS_BLOCKED" | "CFG_REDIRECT_MISMATCH" | "CFG_SIGNIN_FAILING" | "CFG_RESPONSE_MIXED";
                /** @enum {string} */
                via: "pattern" | "kind";
                generic: boolean;
                title: string;
                observed: string;
                causes: string[];
                steps: string[];
                evidence: {
                    key: string;
                    label: string;
                    value: string;
                }[];
                notes: {
                    [key: string]: string;
                };
            };
            links: {
                provider: string;
                eventId: string | null;
                deliveryId: string | null;
                /** Format: date-time */
                createdAt: string;
            }[];
        };
        FixPrompt: {
            catalogVersion: number;
            /** @enum {string} */
            builder: "lovable" | "bolt" | "v0" | "cursor" | "claude_code" | "replit";
            builderLabel: string;
            prompt: string;
        };
        IngestAccepted: {
            accepted: number;
            rejected: number;
            results: ({
                index: number;
                /** @constant */
                status: "accepted";
            } | {
                index: number;
                /** @constant */
                status: "rejected";
                /** @constant */
                code: "invalid_record";
            })[];
        };
        IngestRejected: {
            error: {
                /** @enum {string} */
                code: "invalid_request" | "unauthenticated" | "invalid_records" | "not_found" | "payload_too_large" | "limit_reached" | "quota_exceeded" | "rate_limited" | "internal_error" | "invalid_config" | "unsafe_database" | "not_ready" | "db_unavailable" | "auth_unavailable" | "overloaded";
                message: string;
                request_id: string;
            };
            results: ({
                index: number;
                /** @constant */
                status: "accepted";
            } | {
                index: number;
                /** @constant */
                status: "rejected";
                /** @constant */
                code: "invalid_record";
            })[];
        };
    };
    responses: never;
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    getMe: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Verified caller */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Me"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    deleteMe: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Access ended; data removal follows */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        status: "scheduled";
                    };
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listMyAuditLog: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Own actions, newest first */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["AuditEntry"][];
                        nextCursor: string | null;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listProjects: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Own projects, newest first */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["Project"][];
                        nextCursor: string | null;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    createProject: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    /** @enum {string} */
                    workflow: "supabase" | "vercel" | "custom";
                };
            };
        };
        responses: {
            /** @description Created */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Project"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getProject: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Project */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Project"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    deleteProject: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    updateProject: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                };
            };
        };
        responses: {
            /** @description Updated */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Project"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listApiKeys: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Keys of one environment, newest first */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["ApiKey"][];
                        nextCursor: string | null;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    createApiKey: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    label: string;
                };
            };
        };
        responses: {
            /** @description Created; secret shown once */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["CreatedApiKey"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    revokeApiKey: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
                keyId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Revoked */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listMonitors: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Monitors of one environment, oldest first */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["Monitor"][];
                        nextCursor: string | null;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    createMonitor: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name: string;
                    url: string;
                    intervalSeconds?: number;
                    timeoutMs?: number;
                    expectedStatus?: (number | [
                        number,
                        number
                    ])[];
                    latencyThresholdMs?: number | null;
                    assertions?: {
                        path: string;
                        /** @enum {string} */
                        op: "eq" | "neq" | "exists" | "absent" | "gt" | "gte" | "lt" | "lte" | "contains" | "type";
                        value?: string | number | boolean | null;
                    }[];
                    failThreshold?: number;
                    recoverThreshold?: number;
                    enabled?: boolean;
                    cors?: {
                        origins: string[];
                        /** @enum {string} */
                        method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
                        headers: string[];
                        credentials: boolean;
                    };
                };
            };
        };
        responses: {
            /** @description Created */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Monitor"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getMonitor: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                monitorId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Monitor */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Monitor"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    deleteMonitor: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                monitorId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    updateMonitor: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                monitorId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    name?: string;
                    url?: string;
                    intervalSeconds?: number;
                    timeoutMs?: number;
                    expectedStatus?: (number | [
                        number,
                        number
                    ])[];
                    latencyThresholdMs?: number | null;
                    assertions?: {
                        path: string;
                        /** @enum {string} */
                        op: "eq" | "neq" | "exists" | "absent" | "gt" | "gte" | "lt" | "lte" | "contains" | "type";
                        value?: string | number | boolean | null;
                    }[];
                    failThreshold?: number;
                    recoverThreshold?: number;
                    enabled?: boolean;
                    cors?: {
                        origins: string[];
                        /** @enum {string} */
                        method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
                        headers: string[];
                        credentials: boolean;
                    };
                };
            };
        };
        responses: {
            /** @description Updated */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Monitor"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    runMonitor: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                monitorId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Scheduled */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Monitor"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listMonitorChecks: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: never;
            path: {
                projectId: string;
                monitorId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Check history, newest first */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["MonitorCheck"][];
                        nextCursor: string | null;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listStepRules: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Rules of one environment */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["StepRule"][];
                    };
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    putStepRule: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    provider: string;
                    eventType: string;
                    steps?: string[];
                    anyOf?: string[];
                    enabled?: boolean;
                };
            };
        };
        responses: {
            /** @description The rule */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["StepRule"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    deleteStepRule: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                ruleId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getOauthConfig: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Declared settings and the comparison */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OauthConfigState"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    putOauthConfig: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    appOrigin: string;
                    redirectUris: string[];
                    callbackPath?: string;
                };
            };
        };
        responses: {
            /** @description Saved */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["OauthConfigState"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    deleteOauthConfig: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Removed (also when there was nothing) */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getDiagnosis: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description The diagnosis */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Diagnosis"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    putDiagnosisProbe: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    url: string;
                };
            };
        };
        responses: {
            /** @description The endpoint check */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["EndpointProbe"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    deleteDiagnosisProbe: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Deleted */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    runDiagnosisProbe: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Scheduled */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["EndpointProbe"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listAlertRecipients: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: never;
            path: {
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Recipients, oldest first */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["AlertRecipient"][];
                        nextCursor: string | null;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    addAlertRecipient: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    email: string;
                };
            };
        };
        responses: {
            /** @description Address already present */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AlertRecipient"];
                };
            };
            /** @description Added; verification mail queued */
            201: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AlertRecipient"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            409: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    resendAlertVerification: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                recipientId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Verification mail queued */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AlertRecipient"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    removeAlertRecipient: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                recipientId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Removed */
            204: {
                headers: {
                    [name: string]: unknown;
                };
                content?: never;
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listUndeliveredAlerts: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
            };
            header?: never;
            path: {
                projectId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Alert mails that will not arrive, newest first */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["UndeliveredAlert"][];
                        nextCursor: string | null;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listAlertRules: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description One rule per incident kind */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["AlertRule"][];
                    };
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    setAlertRule: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
                kind: "failed" | "signature_invalid" | "unverified" | "double_processed" | "incomplete" | "slow" | "env_mismatch" | "outbound_no_timeout" | "outbound_timeout" | "outbound_http_error" | "outbound_slow" | "monitor_down" | "payment_not_applied" | "env_var_missing" | "email_status_not_applied" | "config_url_suspect" | "env_public_secret" | "cors_misconfig" | "oauth_config_inconsistent" | "route_errors" | "route_slow" | "route_incomplete" | "auth_failure_spike" | "response_inconsistent" | "third_party_unexpected";
            };
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    enabled: boolean;
                };
            };
        };
        responses: {
            /** @description Updated */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["AlertRule"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    sendTestAlert: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Queued */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        queued: true;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getOverview: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Environment overview */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Overview"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getSetupStatus: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Setup progress */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["SetupStatus"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getReadiness: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Last stored results */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Readiness"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    runReadiness: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Results computed now */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Readiness"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listFunctionSettings: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Latest report per name */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["FunctionSettings"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listRoutes: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Route counts of the last 24 hours */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ApiRoutes"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listDeliveries: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
                provider?: string;
                eventType?: string;
                outcome?: "failed" | "processed" | "skipped_duplicate" | "in_progress";
                signature?: "valid" | "invalid" | "not_checked";
                synthetic?: "true" | "false";
                conflict?: "true" | "false";
                envMismatch?: "true" | "false";
            };
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Handler runs, newest first */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["Delivery"][];
                        nextCursor: string | null;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getDelivery: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
                deliveryId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Delivery */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["DeliveryDetail"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    listIncidents: {
        parameters: {
            query?: {
                limit?: number;
                cursor?: string;
                status?: "open" | "acknowledged" | "resolved" | "active";
                kind?: "failed" | "signature_invalid" | "unverified" | "double_processed" | "incomplete" | "slow" | "env_mismatch" | "outbound_no_timeout" | "outbound_timeout" | "outbound_http_error" | "outbound_slow" | "monitor_down" | "payment_not_applied" | "env_var_missing" | "email_status_not_applied" | "config_url_suspect" | "env_public_secret" | "cors_misconfig" | "oauth_config_inconsistent" | "route_errors" | "route_slow" | "route_incomplete" | "auth_failure_spike" | "response_inconsistent" | "third_party_unexpected";
            };
            header?: never;
            path: {
                projectId: string;
                env: "test" | "live";
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Newest activity first */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        items: components["schemas"]["Incident"][];
                        nextCursor: string | null;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getIncident: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                incidentId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Incident */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IncidentDetail"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    getFixPrompt: {
        parameters: {
            query: {
                builder: "lovable" | "bolt" | "v0" | "cursor" | "claude_code" | "replit";
            };
            header?: never;
            path: {
                projectId: string;
                incidentId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Copy-fix-prompt for one builder */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["FixPrompt"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    acknowledgeIncident: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                incidentId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Current record */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Incident"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    resolveIncident: {
        parameters: {
            query?: never;
            header?: never;
            path: {
                projectId: string;
                incidentId: string;
            };
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Current record */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Incident"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            404: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    ping: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Key works */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        ok: true;
                        /** @enum {string} */
                        environment: "test" | "live";
                    };
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    ingest: {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    records: ({
                        /** @constant */
                        kind: "start";
                        /** Format: uuid */
                        delivery_id: string;
                        provider: string;
                        /** Format: date-time */
                        started_at?: string;
                        sdk?: {
                            version: string;
                            runtime: string;
                            /** Format: uuid */
                            instance: string;
                        };
                        release?: string;
                        /** @enum {string} */
                        deploy_env?: "production" | "preview" | "development" | "unknown";
                        synthetic?: boolean;
                    } | {
                        /** @constant */
                        kind: "verified";
                        /** Format: uuid */
                        delivery_id: string;
                        provider: string;
                        event_id: string;
                        event_type: string;
                        livemode?: boolean | null;
                        object_type?: string;
                        object_id?: string;
                        provider_created?: number;
                        api_version?: string;
                    } | {
                        /** @constant */
                        kind: "reject";
                        /** Format: uuid */
                        delivery_id: string;
                        provider: string;
                        reason: string;
                    } | {
                        /** @constant */
                        kind: "finish";
                        /** Format: uuid */
                        delivery_id: string;
                        provider: string;
                        /** @enum {string} */
                        outcome: "processed" | "failed" | "skipped_duplicate";
                        /** @enum {string} */
                        signature?: "valid" | "invalid" | "not_checked";
                        http_status_returned?: number;
                        duration_ms?: number;
                        error?: {
                            code?: string;
                            class?: string;
                            message?: string;
                        };
                        steps?: {
                            name: string;
                            ok: boolean;
                            ms: number;
                            rows?: number;
                            code?: string;
                        }[];
                    } | {
                        /** @constant */
                        kind: "call";
                        /** Format: uuid */
                        delivery_id: string;
                        provider: string;
                        seq: number;
                        /** @enum {string} */
                        method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
                        host: string;
                        status?: number;
                        ms: number;
                        timeout_set: boolean;
                        /** @enum {string} */
                        outcome: "ok" | "http_error" | "timeout" | "network" | "aborted";
                        /** @enum {string} */
                        content_class?: "json" | "text" | "html" | "binary" | "other";
                        size?: number;
                        label?: string;
                    } | {
                        /** @constant */
                        kind: "sdk_health";
                        /** Format: uuid */
                        sdk_instance: string;
                        dropped: number;
                        retried: number;
                        last_error_code?: string;
                    } | {
                        /** @constant */
                        kind: "config";
                        /** Format: uuid */
                        sdk_instance: string;
                        checked: string[];
                        missing: string[];
                        /** @enum {string} */
                        deploy_env?: "production" | "preview" | "development" | "unknown";
                        urls?: {
                            label: string;
                            host: string;
                            /** @enum {string} */
                            scheme: "http" | "https" | "other";
                        }[];
                    } | {
                        /** @constant */
                        kind: "request";
                        /** Format: uuid */
                        sdk_instance: string;
                        /** Format: uuid */
                        request_id: string;
                        /** @enum {string} */
                        phase: "start" | "end";
                        route: string;
                        /** @enum {string} */
                        method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";
                        status?: number;
                        ms?: number;
                        max_ms?: number;
                        error_code?: string;
                        /** @enum {string} */
                        deploy_env?: "production" | "preview" | "development" | "unknown";
                        release?: string;
                        shape?: {
                            /** @enum {string} */
                            family: "error_key" | "message_key" | "json_other" | "html" | "empty" | "non_json";
                            keys: string;
                        };
                    } | {
                        /** @constant */
                        kind: "expect";
                        /** Format: uuid */
                        sdk_instance: string;
                        /** Format: uuid */
                        check_id: string;
                        label: string;
                        host: string;
                        /** @enum {string} */
                        result: "match" | "mismatch";
                        status?: number;
                        /** @enum {string} */
                        content_class?: "json" | "text" | "html" | "binary" | "other";
                        reasons: ("status" | "content_type" | "shape" | "network")[];
                        missing: string[];
                        extra: string[];
                    })[];
                };
            };
        };
        responses: {
            /** @description Committed */
            202: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IngestAccepted"];
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description No valid records */
            422: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["IngestRejected"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    showVerifyPage: {
        parameters: {
            query: {
                token: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Page */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/html": string;
                };
            };
            /** @description Link not valid */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/html": string;
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    confirmVerify: {
        parameters: {
            query: {
                token: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Page */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/html": string;
                };
            };
            /** @description Link not valid */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/html": string;
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    showMutePage: {
        parameters: {
            query: {
                token: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Page */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/html": string;
                };
            };
            /** @description Link not valid */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/html": string;
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    confirmMute: {
        parameters: {
            query: {
                token: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description Page */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/html": string;
                };
            };
            /** @description Link not valid */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "text/html": string;
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
    emailProviderWebhook: {
        parameters: {
            query?: never;
            header: {
                "svix-id": string;
                "svix-timestamp": string;
                "svix-signature": string;
            };
            path?: never;
            cookie?: never;
        };
        requestBody: {
            content: {
                "application/json": {
                    type: string;
                    data: {
                        /** @default [] */
                        to?: string[];
                        bounce?: {
                            type?: string;
                        };
                    };
                };
            };
        };
        responses: {
            /** @description Acknowledged */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": {
                        /** @constant */
                        ok: true;
                        /** @constant */
                        ignored: true;
                    } | {
                        /** @constant */
                        ok: true;
                        replayed: boolean;
                    };
                };
            };
            /** @description Error */
            400: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            401: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            413: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            429: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            500: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
            /** @description Error */
            503: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["Error"];
                };
            };
        };
    };
}
