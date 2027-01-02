import { referralInvalid } from "./referral-errors";

export const TIERS = [
  { level: "Rookie", thresholdMinor: 0, c: 2000 },
  { level: "Pro", thresholdMinor: 100000, c: 2500 },
  { level: "Elite", thresholdMinor: 300000, c: 3000 },
  { level: "Champion", thresholdMinor: 700000, c: 3500 },
  { level: "Legendary", thresholdMinor: 1500000, c: 4000 },
];

export function ratio(n: number, a: number, b: number) {
  if (![n, a, b].every((x) => Number.isSafeInteger(x) && x >= 0) || !b) throw referralInvalid("Invalid monetary amount");
  const result = Number((BigInt(n) * BigInt(a)) / BigInt(b));
  if (!Number.isSafeInteger(result)) throw referralInvalid("Amount exceeds supported range");
  return result;
}

export function sharingPrice(priceMinor: number, c: number, d: number, s: number) {
  if (![c, d, s].every((x) => Number.isInteger(x) && x >= 0 && x <= 10000)) throw referralInvalid("Expected 0–10000 basis points");
  const baseDiscount = ratio(priceMinor, d, 10000);
  const pool = ratio(priceMinor - baseDiscount, c, 10000);
  const shared = ratio(pool, s, 10000);
  const discount = baseDiscount + shared;
  const buyerPays = priceMinor - discount;
  const commission = pool - shared;
  return { baseDiscount, pool, shared, discount, buyerPays, commission, merchantNet: buyerPays - commission };
}

/** Allocate each successive component on the eligible remainder, with stable tie breaking. */
export function allocateSharing(lines: { id: string; amount: number; eligible: boolean }[], c: number, d: number, s: number) {
  if (new Set(lines.map((l) => l.id)).size !== lines.length) throw referralInvalid("Repeated line");
  const weights = lines.map((l) => (l.eligible ? ratio(l.amount, 1, 1) : 0));
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const totals = sharingPrice(sum(weights), c, d, s);
  function allocate(amount: number, w: number[]) {
    const total = sum(w);
    if (!total) return w.map(() => 0);
    const parts = w.map((n) => ratio(amount, n, total));
    const order = w
      .map((n, i) => ({ i, r: (BigInt(n) * BigInt(amount)) % BigInt(total) }))
      .sort((a, b) => Number(b.r - a.r) || (lines[a.i].id < lines[b.i].id ? -1 : 1));
    for (const { i } of order.slice(0, amount - sum(parts))) parts[i]++;
    return parts;
  }
  const base = allocate(totals.baseDiscount, weights);
  const pool = allocate(
    totals.pool,
    weights.map((n, i) => n - base[i]),
  );
  const shared = allocate(totals.shared, pool);
  return lines.map((l, i) => ({
    ...l,
    baseDiscount: base[i],
    shared: shared[i],
    commission: pool[i] - shared[i],
    buyerPays: l.amount - base[i] - shared[i],
  }));
}
