-- Copies on mail: who else received it (cc) and who received it unseen (bcc).
alter table messages add column if not exists cc text[] not null default '{}';
alter table messages add column if not exists bcc text[] not null default '{}';
