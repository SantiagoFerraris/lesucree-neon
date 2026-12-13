CREATE TABLE IF NOT EXISTS public.storage_objects (
  key text PRIMARY KEY,
  mime text NOT NULL,
  data bytea NOT NULL,
  size integer GENERATED ALWAYS AS (octet_length(data)) STORED,
  etag text GENERATED ALWAYS AS (md5(data)) STORED,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.storage_objects ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.storage_objects FROM anon, authenticated;
