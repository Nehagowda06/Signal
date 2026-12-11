-- Up Migration
-- P2.2 (ADR 004): the provider's own creation time and the API version an event was rendered with (verified events).
-- Both are the sender's claim: shown, never used for ordering (I13). Table grants and RLS already cover new columns.
ALTER TABLE deliveries
  ADD COLUMN provider_created_at timestamptz,
  ADD COLUMN api_version text,
  ADD CONSTRAINT deliveries_api_version_len CHECK (api_version IS NULL OR char_length(api_version) <= 40);
ALTER TABLE events
  ADD COLUMN provider_created_at timestamptz,
  ADD COLUMN api_version text,
  ADD CONSTRAINT events_api_version_len CHECK (api_version IS NULL OR char_length(api_version) <= 40);

-- Down Migration
ALTER TABLE events DROP COLUMN provider_created_at, DROP COLUMN api_version;
ALTER TABLE deliveries DROP COLUMN provider_created_at, DROP COLUMN api_version;
