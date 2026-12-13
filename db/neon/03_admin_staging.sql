-- Crea un admin para probar en staging. EDITÁ el email y la contraseña (mín. 12 caracteres) ANTES de ejecutar,
-- y ejecutalo solo en el editor SQL de Neon (no lo subas con tus datos reales al repo).
WITH u AS (
  INSERT INTO auth.users (email, encrypted_password)
  VALUES ('TU_EMAIL@ejemplo.com', crypt('TU_CONTRASEÑA_LARGA', gen_salt('bf', 10)))
  RETURNING id
)
INSERT INTO public.user_roles (user_id, role) SELECT id, 'admin' FROM u;
