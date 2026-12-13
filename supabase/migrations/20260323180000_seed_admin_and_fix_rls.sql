-- Create the administrator manually through Lovable Cloud authentication first.
-- Migrations assign roles to existing accounts only; they never create credentials.
INSERT INTO public.user_roles (user_id, role)
SELECT id, 'admin'::public.app_role
FROM auth.users
WHERE lower(email) = lower('pastelerialesucree@gmail.com')
ON CONFLICT (user_id, role) DO NOTHING;

-- Step 3: Fix orders INSERT policy — allow anonymous users to place orders
                                                                                                                                                                                                                                                                                                        -- The current policy uses TO public which should work, but let's also add anon explicitly
                                                                                                                                                                                                                                                                                                        DROP POLICY IF EXISTS "Anyone can place an order" ON public.orders;
                                                                                                                                                                                                                                                                                                        CREATE POLICY "Anyone can place an order" ON public.orders
                                                                                                                                                                                                                                                                                                          FOR INSERT TO anon, authenticated
                                                                                                                                                                                                                                                                                                            WITH CHECK (true);

                                                                                                                                                                                                                                                                                                            -- Step 4: Ensure storage bucket exists and is public
                                                                                                                                                                                                                                                                                                            INSERT INTO storage.buckets (id, name, public)
                                                                                                                                                                                                                                                                                                            VALUES ('product-images', 'product-images', true)
                                                                                                                                                                                                                                                                                                            ON CONFLICT (id) DO UPDATE SET public = true;