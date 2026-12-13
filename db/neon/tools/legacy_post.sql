-- Columnas que están en la base viva (types.ts) pero en ninguna migración del repo.
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS is_customizable boolean DEFAULT false;
