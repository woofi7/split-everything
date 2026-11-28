-- Write each expense's created_at into the expense entries of the sync log that lack it.
--
-- Phones order expenses of the same day by when they were added, read from the
-- createdAt of the payload they pull. Entries written before the payload carried it
-- have none, and a phone re-reading the log would order those days by chance.
--
-- Idempotent: only entries without a createdAt are touched. Read-only until the
-- final COMMIT, so the counts can be checked first.
--
-- Entity type 2 is Expense in SyncEntityType.

BEGIN;

SELECT 'expense entries without createdAt' AS what, count(*) AS rows
FROM sync_log s
WHERE s.entity_type = 2
  AND NOT (s.payload_json ? 'createdAt')
  AND EXISTS (SELECT 1 FROM expenses e WHERE e.id = s.entity_id);

UPDATE sync_log s
SET payload_json = jsonb_set(
    s.payload_json,
    '{createdAt}',
    to_jsonb(to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"+00:00"')))
FROM expenses e
WHERE e.id = s.entity_id
  AND s.entity_type = 2
  AND NOT (s.payload_json ? 'createdAt');

SELECT 'still without createdAt' AS what, count(*) AS rows
FROM sync_log s
WHERE s.entity_type = 2
  AND NOT (s.payload_json ? 'createdAt')
  AND EXISTS (SELECT 1 FROM expenses e WHERE e.id = s.entity_id);

COMMIT;
