import { supabase } from '@/integrations/supabase/client';
import { fetchAll } from '@/lib/fetchAll';
import { getTodayArgentina } from '@/lib/argentinaTimezone';

const BACKUP_TABLES = [
  'orders', 'order_payments', 'products', 'product_variants', 'coupons',
  'coupon_usage', 'contact_messages', 'zumbita_discount_requests', 'site_settings',
  'customer_profiles', 'customer_aliases',
] as const;

export async function backupExport(onProgress: (completed: number, total: number) => void) {
  const { data: isAdmin, error } = await supabase.rpc('is_admin');
  if (error || isAdmin !== true) throw new Error('Solo los administradores pueden descargar una copia de seguridad.');

  const XLSX = await import('xlsx');
  const workbook = XLSX.utils.book_new();
  onProgress(0, BACKUP_TABLES.length);
  for (const [index, table] of BACKUP_TABLES.entries()) {
    const rows = await fetchAll<Record<string, unknown>>(() =>
      supabase.from(table).select('*').order('id', { ascending: true }),
    );
    const serialized = rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [
      key, value !== null && typeof value === 'object' ? JSON.stringify(value) : value,
    ])));
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(serialized), table);
    onProgress(index + 1, BACKUP_TABLES.length);
    // Let progress notifications render between tables.
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }
  const bytes = XLSX.write(workbook, { bookType: 'xlsx', type: 'array' });
  return {
    blob: new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    filename: `lesucree-backup-${getTodayArgentina()}.xlsx`,
  };
}

export function downloadBackup(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}