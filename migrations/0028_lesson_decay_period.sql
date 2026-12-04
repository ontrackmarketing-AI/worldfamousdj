-- The marker is updated under the same row lock and transaction as the decay.
ALTER TABLE lessons ADD COLUMN last_decay_period date;

-- Preserve already-recorded decay in the current or prior local calendar month.
UPDATE lessons l
   SET last_decay_period = history.period
  FROM (
    SELECT lesson_id, max(date_trunc('month', created_at AT TIME ZONE 'America/Chicago')::date) AS period
      FROM learning_events
     WHERE kind = 'lesson_decayed' AND lesson_id IS NOT NULL
     GROUP BY lesson_id
  ) history
 WHERE l.id = history.lesson_id;
