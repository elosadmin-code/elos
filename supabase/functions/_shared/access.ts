// Quem pode usar o Elos agora ("porteiro"). Uma unica regra, usada pelo bot, pelo resumo das 7h30 e pelos lembretes.
// Datas de pagamento (paid_until) sao dias do calendario de Brasilia.

export interface AccessProfile {
  subscription_status?: string | null
  trial_ends_at?: string | null
  paid_until?: string | null
}

export interface Access { ok: boolean; reason: string }

const DAY = 86400000
const GRACE_DAYS_PAST_DUE = 3

export function brtDay(ms: number): string {
  return new Date(ms - 3 * 3600000).toISOString().slice(0, 10)
}

function dayDiff(a: string, b: string): number {
  // a - b em dias, para datas 'YYYY-MM-DD'
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY)
}

export function accessFor(p: AccessProfile, nowMs: number = Date.now()): Access {
  const status = p.subscription_status ?? 'trialing'
  const today = brtDay(nowMs)
  const paid = p.paid_until ? String(p.paid_until).slice(0, 10) : null

  if (status === 'founder') return { ok: true, reason: 'founder' }

  if (status === 'trialing') {
    if (!p.trial_ends_at) return { ok: true, reason: 'trial' }
    return Date.parse(p.trial_ends_at) >= nowMs ? { ok: true, reason: 'trial' } : { ok: false, reason: 'trial_ended' }
  }
  if (status === 'active') {
    if (!paid) return { ok: true, reason: 'active' }
    return dayDiff(today, paid) <= GRACE_DAYS_PAST_DUE ? { ok: true, reason: 'active' } : { ok: false, reason: 'payment_missing' }
  }
  if (status === 'past_due') {
    if (!paid) return { ok: false, reason: 'payment_missing' }
    return dayDiff(today, paid) <= GRACE_DAYS_PAST_DUE ? { ok: true, reason: 'grace' } : { ok: false, reason: 'payment_missing' }
  }
  if (status === 'canceled') {
    // quem cancelou usa ate o fim do periodo ja pago
    if (!paid) return { ok: false, reason: 'canceled' }
    return dayDiff(today, paid) <= 0 ? { ok: true, reason: 'canceled_until_paid' } : { ok: false, reason: 'canceled' }
  }
  return { ok: false, reason: status }
}
