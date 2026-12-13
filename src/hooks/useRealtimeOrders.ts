import { useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { formatPrice } from '@/lib/formatPrice';

// Antes: canal realtime de Supabase. Neon (región São Paulo) no tiene Realtime, así que el admin consulta
// cada 45 s mientras la pestaña está visible (una sola consulta liviana por tabla; no mantiene la base despierta si nadie está en el admin).
const POLL_MS = 45_000;

export function useRealtimeOrders() {
  const qc = useQueryClient();

  useEffect(() => {
    let lastOrderAt = new Date().toISOString();
    let lastMessageAt = lastOrderAt;
    let stopped = false;

    const tick = async () => {
      if (stopped || document.visibilityState !== 'visible') return;
      const [orders, messages] = await Promise.all([
        supabase.from('orders').select('customer_name, total, created_at').gt('created_at', lastOrderAt).order('created_at', { ascending: true }).limit(20),
        supabase.from('contact_messages').select('created_at').gt('created_at', lastMessageAt).order('created_at', { ascending: true }).limit(20),
      ]);
      if (stopped) return;
      if (orders.data?.length) {
        lastOrderAt = orders.data[orders.data.length - 1].created_at as string;
        for (const order of orders.data) {
          toast(`🎂 Nuevo pedido de ${order.customer_name} — ${formatPrice(Number(order.total))}`, { duration: 6000 });
        }
        qc.invalidateQueries({ queryKey: ['admin-dashboard-orders'] });
        qc.invalidateQueries({ queryKey: ['admin-orders'] });
        qc.invalidateQueries({ queryKey: ['admin-dashboard-messages'] });
        localStorage.setItem('lastNewOrderAt', new Date().toISOString());
      }
      if (messages.data?.length) {
        lastMessageAt = messages.data[messages.data.length - 1].created_at as string;
        toast('📩 Nuevo mensaje de contacto', { duration: 4000 });
        qc.invalidateQueries({ queryKey: ['admin-dashboard-messages'] });
        qc.invalidateQueries({ queryKey: ['admin-messages'] });
      }
    };

    const id = window.setInterval(tick, POLL_MS);
    return () => { stopped = true; window.clearInterval(id); };
  }, [qc]);
}
