import { matchesPersonalCouponContact } from './personalCoupon.ts';
const registered = { email: 'student@example.com', phone: '5493415551234' };
const check = (actual: boolean, expected: boolean) => { if (actual !== expected) throw new Error('Personal coupon contact rule failed'); };
Deno.test('four-digit phone suffix cannot validate a personal coupon', () => check(matchesPersonalCouponContact({ email: registered.email, phone: '1234' }, registered), false));
Deno.test('phone match alone cannot validate a personal coupon', () => check(matchesPersonalCouponContact({ phone: registered.phone }, registered), false));
Deno.test('email match alone cannot validate a personal coupon', () => check(matchesPersonalCouponContact({ email: registered.email }, registered), false));
Deno.test('different email cannot validate a personal coupon', () => check(matchesPersonalCouponContact({ email: 'other@example.com', phone: registered.phone }, registered), false));
Deno.test('full matching contacts accept formatting and email case', () => check(matchesPersonalCouponContact({ email: ' Student@Example.com ', phone: '+54 9 341 555-1234' }, registered), true));
Deno.test('long national phone remains compatible with country-code formatting', () => check(matchesPersonalCouponContact({ email: registered.email, phone: '3415551234' }, registered), true));