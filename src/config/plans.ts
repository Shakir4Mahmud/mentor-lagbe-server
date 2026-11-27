export type PlanInfo = {
  name: string;
  description: string;
  prices: Record<string, number>;
};

// Dam shudhu server-e define hoy — client theke kono amount ashbe na.
// Stripe.Update amount cents-e pathano hoy; SSLCommerz shudhu BDT use kore.
export const plans: Record<string, PlanInfo> = {
  student: {
    name: "Pro Student",
    description: "Priority booking, Pro badge and unlimited saved tuitions",
    prices: { bdt: 99, usd: 1 },
  },
  tutor: {
    name: "Pro Tutor",
    description: "Unlimited tuition posts and a verified badge",
    prices: { bdt: 199, usd: 2 },
  },
};

export function getPlan(role: string): PlanInfo | null {
  return plans[role] || null;
}
