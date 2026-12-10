-- Discovery reads each saved business's own website or social page once, for a
-- public email and phone (stage 04 of 10_merchant_discovery). enriched_at says
-- it was read, so the next call moves on. Additive: run before deploying.
alter table contacts add column if not exists enriched_at timestamptz;
