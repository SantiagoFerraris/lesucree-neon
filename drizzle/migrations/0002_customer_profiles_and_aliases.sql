CREATE TABLE public.customer_profiles (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), canonical_key text UNIQUE NOT NULL, display_name text, phone text, customer_type text NOT NULL DEFAULT 'retail' CHECK(customer_type IN ('retail','wholesale')), is_internal boolean NOT NULL DEFAULT false, notes text, created_at timestamptz DEFAULT now());
GRANT SELECT,INSERT,UPDATE,DELETE ON public.customer_profiles TO authenticated;
GRANT ALL ON public.customer_profiles TO service_role;
REVOKE ALL ON public.customer_profiles FROM anon;
ALTER TABLE public.customer_profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins manage customer profiles" ON public.customer_profiles FOR ALL TO authenticated USING(public.has_role(auth.uid(),'admin'::public.app_role)) WITH CHECK(public.has_role(auth.uid(),'admin'::public.app_role));
CREATE TABLE public.customer_aliases (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), alias_key text UNIQUE NOT NULL, canonical_key text NOT NULL REFERENCES public.customer_profiles(canonical_key) ON DELETE CASCADE, kind text NOT NULL CHECK(kind IN ('merge','phone')), created_at timestamptz DEFAULT now());
GRANT SELECT,INSERT,UPDATE,DELETE ON public.customer_aliases TO authenticated;
GRANT ALL ON public.customer_aliases TO service_role;
REVOKE ALL ON public.customer_aliases FROM anon;
ALTER TABLE public.customer_aliases ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins manage customer aliases" ON public.customer_aliases FOR ALL TO authenticated USING(public.has_role(auth.uid(),'admin'::public.app_role)) WITH CHECK(public.has_role(auth.uid(),'admin'::public.app_role));
CREATE INDEX customer_aliases_canonical_idx ON public.customer_aliases(canonical_key);
CREATE FUNCTION public.guard_customer_alias() RETURNS trigger LANGUAGE plpgsql SET search_path=public AS $$ BEGIN PERFORM pg_advisory_xact_lock(61020261203); IF NEW.alias_key=NEW.canonical_key OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE alias_key=NEW.canonical_key AND id<>NEW.id) OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE canonical_key=NEW.alias_key AND id<>NEW.id) THEN RAISE EXCEPTION 'La fusión formaría una cadena o un ciclo.'; END IF; RETURN NEW; END; $$;
CREATE TRIGGER guard_customer_alias BEFORE INSERT OR UPDATE ON public.customer_aliases FOR EACH ROW EXECUTE FUNCTION public.guard_customer_alias();
CREATE FUNCTION public.merge_customer_profiles(main_key text,source_keys text[],main_name text DEFAULT NULL) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE source_key text; BEGIN
IF NOT public.has_role(auth.uid(),'admin'::public.app_role) THEN RAISE EXCEPTION 'Solo administradores.'; END IF; PERFORM pg_advisory_xact_lock(61020261203);
IF main_key IS NULL OR btrim(main_key)='' OR coalesce(cardinality(source_keys),0)=0 OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE alias_key=main_key) THEN RAISE EXCEPTION 'Selección inválida o desactualizada.'; END IF;
INSERT INTO public.customer_profiles(canonical_key,display_name) VALUES(main_key,main_name) ON CONFLICT(canonical_key) DO NOTHING;
FOREACH source_key IN ARRAY source_keys LOOP
IF source_key IS NULL OR btrim(source_key)='' OR source_key=main_key OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE alias_key=source_key AND canonical_key<>main_key) THEN RAISE EXCEPTION 'Selección inválida o desactualizada.'; END IF;
UPDATE public.customer_aliases SET canonical_key=main_key WHERE canonical_key=source_key;
INSERT INTO public.customer_aliases(alias_key,canonical_key,kind) VALUES(source_key,main_key,'merge') ON CONFLICT(alias_key) DO NOTHING;
END LOOP; END; $$;
CREATE FUNCTION public.undo_customer_merge(profile_key text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ BEGIN IF NOT public.has_role(auth.uid(),'admin'::public.app_role) THEN RAISE EXCEPTION 'Solo administradores.'; END IF; PERFORM pg_advisory_xact_lock(61020261203); DELETE FROM public.customer_aliases WHERE canonical_key=profile_key AND kind='merge'; END; $$;
CREATE FUNCTION public.save_customer_profile(profile_key text,profile_name text DEFAULT NULL,internal_flag boolean DEFAULT NULL,wholesale_flag boolean DEFAULT NULL,mobile_phone text DEFAULT NULL) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$ DECLARE phone_key text; other_key text; BEGIN
IF NOT public.has_role(auth.uid(),'admin'::public.app_role) THEN RAISE EXCEPTION 'Solo administradores.'; END IF; PERFORM pg_advisory_xact_lock(61020261203);
IF profile_key IS NULL OR btrim(profile_key)='' OR EXISTS(SELECT 1 FROM public.customer_aliases WHERE alias_key=profile_key) THEN RAISE EXCEPTION 'Cliente desactualizado. Actualizá la página.'; END IF;
IF mobile_phone IS NOT NULL THEN
IF mobile_phone !~ '^549[0-9]{10}$' THEN RAISE EXCEPTION 'Ingresá el número con característica, sin 0 ni 15 (ej: 341 3598778)'; END IF;
phone_key:='phone:'||mobile_phone; SELECT canonical_key INTO other_key FROM public.customer_aliases WHERE alias_key=phone_key;
IF other_key IS NOT NULL AND other_key<>profile_key THEN RAISE EXCEPTION 'Este teléfono pertenece a otro cliente. Revisá la fusión.'; END IF;
IF EXISTS(SELECT 1 FROM public.customer_profiles p WHERE phone=mobile_phone AND canonical_key<>profile_key AND NOT EXISTS(SELECT 1 FROM public.customer_aliases a WHERE a.alias_key=p.canonical_key AND a.canonical_key=profile_key)) THEN RAISE EXCEPTION 'Este teléfono pertenece a otro cliente. Revisá la fusión.'; END IF;
IF EXISTS(SELECT 1 FROM public.orders o CROSS JOIN LATERAL(SELECT regexp_replace(coalesce(o.customer_phone,''),'[^0-9]','','g') AS digits) d LEFT JOIN public.customer_aliases a ON a.alias_key='phone:'||d.digits WHERE CASE WHEN d.digits ~ '^549[0-9]{10}$' THEN d.digits WHEN d.digits ~ '^[23][0-9]{9}$' THEN '549'||d.digits WHEN d.digits ~ '^54[0-9]{10}$' AND d.digits NOT LIKE '549%' THEN '549'||substring(d.digits FROM 3) ELSE NULL END=mobile_phone AND coalesce(a.canonical_key,'phone:'||d.digits)<>profile_key) THEN RAISE EXCEPTION 'Este teléfono pertenece a otro cliente. Revisá la fusión.'; END IF;
END IF;
INSERT INTO public.customer_profiles(canonical_key,display_name,is_internal,customer_type,phone) VALUES(profile_key,profile_name,coalesce(internal_flag,false),CASE WHEN wholesale_flag IS TRUE THEN 'wholesale' ELSE 'retail' END,mobile_phone) ON CONFLICT(canonical_key) DO UPDATE SET display_name=coalesce(EXCLUDED.display_name,customer_profiles.display_name),is_internal=coalesce(internal_flag,customer_profiles.is_internal),customer_type=CASE WHEN wholesale_flag IS NULL THEN customer_profiles.customer_type WHEN wholesale_flag THEN 'wholesale' ELSE 'retail' END,phone=coalesce(mobile_phone,customer_profiles.phone);
IF mobile_phone IS NOT NULL AND phone_key<>profile_key THEN INSERT INTO public.customer_aliases(alias_key,canonical_key,kind) VALUES(phone_key,profile_key,'phone') ON CONFLICT(alias_key) DO NOTHING; END IF;
END; $$;
REVOKE ALL ON FUNCTION public.merge_customer_profiles(text,text[],text),public.undo_customer_merge(text),public.save_customer_profile(text,text,boolean,boolean,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.merge_customer_profiles(text,text[],text),public.undo_customer_merge(text),public.save_customer_profile(text,text,boolean,boolean,text) TO authenticated,service_role;