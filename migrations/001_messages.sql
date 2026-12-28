CREATE TABLE messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  whatsapp_id text NOT NULL UNIQUE,          -- WhatsApp may send the same message again
  from_phone  text NOT NULL,
  from_name   text,
  kind        text NOT NULL,                 -- text, image, audio...
  body        text NOT NULL DEFAULT '',
  sent_at     timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  category    text CHECK (category IN ('booking', 'complaint', 'question', 'other')),
  urgent      boolean,
  sorted_by   text CHECK (sorted_by IN ('model', 'keywords')),
  sorted_at   timestamptz,
  -- Sorted means all four are filled in, waiting means none of them is.
  CHECK (num_nulls(category, urgent, sorted_by, sorted_at) IN (0, 4))
);

-- The inbox: newest first. The id decides between two messages of the same second.
CREATE INDEX messages_inbox ON messages (sent_at DESC, id DESC);

-- Only the waiting messages are in this index, so it stays small.
CREATE INDEX messages_waiting ON messages (received_at) WHERE sorted_at IS NULL;
