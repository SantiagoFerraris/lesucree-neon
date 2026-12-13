CREATE TABLE public.client_errors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message text NOT NULL,
  stack text,
  path text NOT NULL,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, DELETE ON public.client_errors TO authenticated;
GRANT ALL ON public.client_errors TO service_role;
ALTER TABLE public.client_errors ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins can read client errors" ON public.client_errors FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY "Admins can delete client errors" ON public.client_errors FOR DELETE TO authenticated USING (public.is_admin());
CREATE INDEX client_errors_created_at_idx ON public.client_errors (created_at DESC);
CREATE OR REPLACE FUNCTION public.consume_client_error_limit(ip_identifier text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF ip_identifier IS NULL OR length(ip_identifier) = 0 OR length(ip_identifier) > 128 THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('client_error:' || ip_identifier, 0));
  IF (SELECT count(*) FROM public.rate_limits WHERE identifier = ip_identifier AND action_type = 'client_error' AND created_at > now() - interval '1 minute') >= 5 THEN
    RETURN false;
  END IF;
  INSERT INTO public.rate_limits (identifier, action_type) VALUES (ip_identifier, 'client_error');
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.consume_client_error_limit(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_client_error_limit(text) TO service_role;