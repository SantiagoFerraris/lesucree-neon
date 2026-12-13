CREATE OR REPLACE FUNCTION public.enforce_personal_coupon_code()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.zumbita_request_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.code IS DISTINCT FROM OLD.code OR OLD.zumbita_request_id IS NULL)
     AND upper(NEW.code) !~ '-[A-HJ-NP-Z2-9]{10,}$' THEN
    RAISE EXCEPTION 'El código personal debe terminar con 10 caracteres aleatorios.' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS enforce_personal_coupon_code ON public.coupons;
CREATE TRIGGER enforce_personal_coupon_code
BEFORE INSERT OR UPDATE ON public.coupons
FOR EACH ROW EXECUTE FUNCTION public.enforce_personal_coupon_code();