// Chamadas ao Asaas (cobranca). Ambiente: sandbox por padrao; producao so com ASAAS_ENV=production.
// A chave (ASAAS_API_KEY) fica nos segredos do Supabase e nunca aparece em log.

export const PLANS = {
  MONTHLY: { value: 57, label: 'mensal', cycle: 'MONTHLY', text: 'R$ 57 por mês' },
  YEARLY: { value: 577, label: 'anual', cycle: 'YEARLY', text: 'R$ 577 por ano (sai a R$ 48,08 por mês)' },
} as const
export type Cycle = keyof typeof PLANS

const base = () =>
  Deno.env.get('ASAAS_ENV') === 'production' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3'

async function call(method: string, path: string, body?: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  const key = Deno.env.get('ASAAS_API_KEY') || ''
  if (!key) return { ok: false, status: 0, data: { error: 'no_api_key' } }
  try {
    const res = await fetch(`${base()}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'access_token': key, 'User-Agent': 'Elos' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    let data: any = null
    try { data = await res.json() } catch (_e) { data = null }
    if (!res.ok) console.error('[ELOS-ASAAS] API', method, path, res.status, JSON.stringify(data)?.slice(0, 300))
    return { ok: res.ok, status: res.status, data }
  } catch (e) {
    console.error('[ELOS-ASAAS] API falhou', method, path, String(e)?.slice(0, 200))
    return { ok: false, status: 0, data: { error: 'network' } }
  }
}

export type PayMethod = 'PIX' | 'CREDIT_CARD'

// Link de assinatura hospedado pelo Asaas: a pessoa preenche os proprios dados la.
// Forma de pagamento fixa (Pix ou cartao), sem boleto.
export async function createSubscriptionLink(cycle: Cycle, method: PayMethod): Promise<{ id: string; url: string } | null> {
  const plan = PLANS[cycle]
  const r = await call('POST', '/paymentLinks', {
    name: `Elos ${plan.label}`,
    description: `Assinatura ${plan.label} do Elos: ${plan.text}. Cancele quando quiser pelo WhatsApp.`,
    value: plan.value,
    billingType: method,
    chargeType: 'RECURRENT',
    subscriptionCycle: plan.cycle,
    dueDateLimitDays: 3,
    notificationEnabled: true,
    isAddressRequired: false,
  })
  if (!r.ok || !r.data?.id || !r.data?.url) return null
  return { id: String(r.data.id), url: String(r.data.url) }
}

// Desativa o link (nao apaga: nao mexe em assinaturas ja criadas por ele)
export async function deactivateLink(id: string): Promise<boolean> {
  const r = await call('PUT', `/paymentLinks/${id}`, { active: false })
  return r.ok
}

export async function cancelSubscription(id: string): Promise<boolean> {
  const r = await call('DELETE', `/subscriptions/${id}`)
  // 404 = ja nao existe: para o nosso efeito, esta cancelada
  return r.ok || r.status === 404
}
