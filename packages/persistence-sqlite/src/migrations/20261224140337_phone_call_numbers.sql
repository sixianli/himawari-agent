ALTER TABLE phone_calls ADD COLUMN number TEXT CHECK (number IS NULL OR length(number) BETWEEN 3 AND 32);

CREATE INDEX phone_calls_placed_to ON phone_calls (owner_id, agent_id, number, created_at, id)
  WHERE direction = 'placed';
