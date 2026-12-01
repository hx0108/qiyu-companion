WITH due AS (
  SELECT account_id, event_id
  FROM trial_behavior_events
  WHERE received_at < statement_timestamp() - INTERVAL '30 days'
  ORDER BY received_at
  LIMIT 2000
  FOR UPDATE SKIP LOCKED
)
DELETE FROM trial_behavior_events AS event
USING due
WHERE event.account_id = due.account_id AND event.event_id = due.event_id;
