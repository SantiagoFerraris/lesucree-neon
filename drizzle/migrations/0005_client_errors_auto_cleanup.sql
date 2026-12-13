CREATE OR REPLACE FUNCTION public.cleanup_old_client_errors()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  DELETE FROM public.client_errors WHERE created_at < now() - interval '30 days';
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION public.cleanup_old_client_errors() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS cleanup_old_client_errors ON public.client_errors;
CREATE TRIGGER cleanup_old_client_errors AFTER INSERT ON public.client_errors
FOR EACH STATEMENT EXECUTE FUNCTION public.cleanup_old_client_errors();