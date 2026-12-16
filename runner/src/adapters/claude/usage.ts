import { parseClaudeUsage } from './normalize.ts';

export function limitsFromUsage(answer: unknown, account?: { email?: string; subscriptionType?: string }) {
  if (!answer || typeof answer !== 'object') return null;
  const reading = parseClaudeUsage(answer, account?.email?.trim());
  const plan = account?.subscriptionType?.trim();
  if (reading && !reading.plan && plan) reading.plan = plan.charAt(0).toUpperCase() + plan.slice(1);
  return reading;
}
