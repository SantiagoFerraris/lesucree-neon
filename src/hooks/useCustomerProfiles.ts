import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAdminAuth } from '@/contexts/AdminAuthContext';
import { fetchAll } from '@/lib/fetchAll';
import { validateArgentineMobile } from '@/lib/phoneValidation';
import type { AliasMap, ProfileMap } from '@/lib/customerKey';
import type { Tables } from '@/integrations/supabase/types';

export function useCustomerProfiles() {
  const qc = useQueryClient();
  const { isAuthenticated } = useAdminAuth();
  const query = useQuery({
    queryKey: ['customer-profiles'], enabled: isAuthenticated, staleTime: Infinity,
    queryFn: async () => {
      const [profiles, aliases] = await Promise.all([
        fetchAll<Tables<'customer_profiles'>>(() => supabase.from('customer_profiles').select('*').order('id')),
        fetchAll<Tables<'customer_aliases'>>(() => supabase.from('customer_aliases').select('*').order('id')),
      ]);
      return { profiles, aliases };
    },
  });
  const maps = useMemo(() => {
    const profileMap: ProfileMap = {}, aliasMap: AliasMap = {};
    if (!query.isError) {
      for (const profile of query.data?.profiles || []) profileMap[profile.canonical_key] = profile;
      for (const alias of query.data?.aliases || []) aliasMap[alias.alias_key] = alias.canonical_key;
    }
    return { profileMap, aliasMap };
  }, [query.data, query.isError]);
  const refresh = () => qc.invalidateQueries({ queryKey: ['customer-profiles'] });
  const saveProfile = async (key: string, changes: { name?: string; isInternal?: boolean; isWholesale?: boolean; phone?: string }) => {
    const normalized = changes.phone === undefined ? undefined : validateArgentineMobile(changes.phone).normalized;
    if (changes.phone !== undefined && !normalized) throw new Error(validateArgentineMobile(changes.phone).reason);
    const { error } = await supabase.rpc('save_customer_profile', {
      profile_key: key, profile_name: changes.name, internal_flag: changes.isInternal,
      wholesale_flag: changes.isWholesale, mobile_phone: normalized || undefined,
    });
    if (error) throw new Error(error.message);
    await refresh();
  };
  const merge = async (mainKey: string, sourceKeys: string[], mainName: string) => {
    const { error } = await supabase.rpc('merge_customer_profiles', { main_key: mainKey, source_keys: sourceKeys, main_name: mainName });
    if (error) throw new Error(error.message);
    await refresh();
  };
  const undoMerge = async (key: string) => {
    const { error } = await supabase.rpc('undo_customer_merge', { profile_key: key });
    if (error) throw new Error(error.message);
    await refresh();
  };
  return { ...maps, aliases: query.isError ? [] : query.data?.aliases || [], isLoading: query.isLoading, isError: query.isError, saveProfile, merge, undoMerge };
}