// Contact matching is not proof of contact ownership; verification is a separate step.
export function matchesPersonalCouponContact(
  supplied: { email?: string | null; phone?: string | null },
  registered: { email?: string | null; phone?: string | null },
): boolean {
  const email = supplied.email?.trim().toLowerCase() ?? '';
  const storedEmail = registered.email?.trim().toLowerCase() ?? '';
  const phone = supplied.phone?.replace(/\D/g, '') ?? '';
  const storedPhone = registered.phone?.replace(/\D/g, '') ?? '';
  const phoneMatches = Math.min(phone.length, storedPhone.length) >= 8 &&
    (phone === storedPhone || phone.endsWith(storedPhone) || storedPhone.endsWith(phone));
  return Boolean(email && storedEmail && email === storedEmail && phoneMatches);
}