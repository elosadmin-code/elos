// asaas-webhook — Elos
// Recebe os avisos do Asaas (pagamento confirmado, atraso, cancelamento) e atualiza o plano.
// Seguranca: o Asaas manda o token combinado no cabecalho "asaas-access-token".
//   Sem ASAAS_WEBHOOK_TOKEN configurado ou com token diferente, responde 401 e nao faz nada.
// Idempotencia: cada evento (id "evt_...") entra uma vez em billing_events.
// Deploy: supabase functions deploy asaas-webhook --no-verify-jwt --project-ref hiwrscxyclsovfbnzmwn

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { deactivateLink } from '../_shared/asaas.ts'

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

const ELOS_LINE = Deno.env.get('ELOS_NUMBER') || '5511910988988'
function lineKey(p: string): string {
  const d = String(p ?? '').split('@')[0].replace(/\D/g, '').replace(/^55/, '')
  return d.length >= 10 ? d.slice(0, 2) + d.slice(-8) : d
}
function isElosLine(p: string): boolean {
  const k = lineKey(p)
  return k.length >= 10 && k === lineKey(ELOS_LINE)
}

async function sendWhatsApp(phone: string, message: string): Promise<boolean> {
  const channelId = Deno.env.get('ZAPI_INSTANCE_ID') || ''
  const secret = Deno.env.get('ZAPI_SECRET_KEY') || ''
  if (!channelId || !secret) return false
  const d = phone.replace(/\D/g, '')
  const identifier = d.startsWith('55') ? d : `55${d}`
  if (isElosLine(identifier)) return false
  try {
    const res = await fetch(`https://api.omni.z-api.io/v1/channels/${channelId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${secret}` },
      body: JSON.stringify({ recipient: { identifier }, content: { type: 'TEXT', body: { message } } }),
    })
    if (!res.ok) console.error('[ELOS-ASAAS] Z-API status', res.status)
    return res.ok
  } catch (_e) {
    return false
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

// Comparacao em tempo constante
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let r = 0
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return r === 0
}

function addPeriod(base: Date, cycle: string | null): Date {
  const d = new Date(base.getTime())
  if (cycle === 'YEARLY') d.setUTCFullYear(d.getUTCFullYear() + 1)
  else d.setUTCMonth(d.getUTCMonth() + 1)
  return d
}

const reaisFmt = (v: number) => `R$ ${Number(v).toFixed(2).replace('.', ',')}`

serve(async (req) => {
  if (req.method !== 'POST') return json({ ok: true })

  const expected = (Deno.env.get('ASAAS_WEBHOOK_TOKEN') || '').trim()
  const got = (req.headers.get('asaas-access-token') || '').trim()
  if (!expected || !safeEqual(expected, got)) {
    console.warn('[ELOS-ASAAS] token ausente ou invalido, ignorando')
    return json({ error: 'unauthorized' }, 401)
  }

  let body: any
  try { body = await req.json() } catch (_e) { return json({ error: 'bad_json' }, 400) }

  const eventId: string = String(body?.id || '')
  const event: string = String(body?.event || '')
  const payment = body?.payment ?? null
  const subscription = body?.subscription ?? null
  if (!eventId || !event) return json({ ok: true, skipped: 'no_event' })

  const paymentId: string | null = payment?.id ?? null
  const subscriptionId: string | null = payment?.subscription ?? subscription?.id ?? null
  const customerId: string | null = payment?.customer ?? subscription?.customer ?? null
  const paymentLinkId: string | null = payment?.paymentLink ?? subscription?.paymentLink ?? null
  const value: number | null = payment?.value ?? subscription?.value ?? null

  // localiza o perfil pela assinatura, pelo cliente ou, na primeira cobranca, pelo link de pagamento que o Elos enviou
  const cols = 'id, full_name, whatsapp_number, subscription_status, billing_cycle, paid_until, asaas_subscription_id, asaas_customer_id, asaas_payment_link_id'
  let profile: any = null
  if (subscriptionId) {
    const { data } = await supabase.from('profiles').select(cols)
      .eq('asaas_subscription_id', subscriptionId).maybeSingle()
    profile = data
  }
  if (!profile && customerId) {
    const { data } = await supabase.from('profiles').select(cols)
      .eq('asaas_customer_id', customerId).maybeSingle()
    profile = data
  }
  if (!profile && paymentLinkId) {
    const { data } = await supabase.from('profiles').select(cols)
      .eq('asaas_payment_link_id', paymentLinkId).maybeSingle()
    profile = data
  }

  // guarda os ids da assinatura e do cliente assim que aparecem (eventos seguintes passam a achar o perfil direto)
  if (profile) {
    const ids: Record<string, string> = {}
    if (subscriptionId && !profile.asaas_subscription_id) ids.asaas_subscription_id = subscriptionId
    if (customerId && !profile.asaas_customer_id) ids.asaas_customer_id = customerId
    if (Object.keys(ids).length > 0) {
      const { error: idErr } = await supabase.from('profiles').update(ids).eq('id', profile.id)
      if (idErr) console.error('[ELOS-ASAAS] erro ao guardar ids:', JSON.stringify(idErr))
      else profile = { ...profile, ...ids }
    }
  }

  // regra de idempotencia: o mesmo evento nunca roda duas vezes
  const { error: evErr } = await supabase.from('billing_events').insert({
    event_id: eventId, event, payment_id: paymentId, subscription_id: subscriptionId,
    user_id: profile?.id ?? null, value,
  })
  if (evErr) {
    if (evErr.code === '23505') return json({ ok: true, skipped: 'duplicate_event' })
    console.error('[ELOS-ASAAS] erro ao registrar evento:', JSON.stringify(evErr))
    return json({ error: 'db_error' }, 500)
  }

  if (!profile) {
    console.warn('[ELOS-ASAAS] evento sem perfil correspondente:', event)
    return json({ ok: true, skipped: 'no_profile' })
  }

  try {
    if (event === 'PAYMENT_CONFIRMED' || event === 'PAYMENT_RECEIVED') {
      // cartao gera CONFIRMED e, semanas depois, RECEIVED para o mesmo pagamento: so o primeiro vale
      const { count } = await supabase.from('billing_events').select('id', { count: 'exact', head: true })
        .eq('payment_id', paymentId).in('event', ['PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED'])
      if ((count ?? 0) > 1) return json({ ok: true, skipped: 'payment_already_counted' })

      const now = new Date()
      const current = profile.paid_until ? new Date(`${profile.paid_until}T12:00:00Z`) : null
      const base = current && current.getTime() > now.getTime() ? current : now
      const until = addPeriod(base, profile.billing_cycle).toISOString().slice(0, 10)
      const wasActive = profile.subscription_status === 'active'

      const { error } = await supabase.from('profiles').update({
        subscription_status: 'active', paid_until: until, canceled_at: null,
      }).eq('id', profile.id)
      if (error) throw error

      // o link ja cumpriu o papel: desativa para ninguem criar uma segunda assinatura por ele
      if (profile.asaas_payment_link_id) {
        const closed = await deactivateLink(profile.asaas_payment_link_id)
        if (!closed) console.warn('[ELOS-ASAAS] nao consegui desativar o link de pagamento')
      }

      if (!wasActive) {
        const plano = profile.billing_cycle === 'YEARLY' ? 'anual' : 'mensal'
        await sendWhatsApp(profile.whatsapp_number,
          `Pagamento confirmado. Seu plano ${plano} do Elos está ativo. Obrigado por entrar! Se precisar de qualquer ajuda, é só me chamar por aqui.`)
        const owner = Deno.env.get('OWNER_PHONE') || ''
        if (owner) {
          const quem = profile.full_name || `final ${String(profile.whatsapp_number).slice(-4)}`
          await sendWhatsApp(owner, `Nova assinatura no Elos: ${quem}, plano ${plano}, ${reaisFmt(value ?? 0)}.`)
        }
      }
    } else if (event === 'PAYMENT_OVERDUE') {
      await supabase.from('profiles').update({ subscription_status: 'past_due' }).eq('id', profile.id)
    } else if (event === 'PAYMENT_REFUNDED') {
      await supabase.from('profiles').update({
        subscription_status: 'canceled', paid_until: null, canceled_at: new Date().toISOString(),
      }).eq('id', profile.id)
      if (profile.whatsapp_number) {
        await sendWhatsApp(profile.whatsapp_number,
          'Seu reembolso do Elos foi processado. O valor volta pela mesma forma de pagamento e aparece na sua fatura ou no extrato do banco em alguns dias.')
      }
    } else if (event === 'SUBSCRIPTION_DELETED' || event === 'SUBSCRIPTION_INACTIVATED') {
      // o acesso segue ate paid_until; quem decide e o porteiro do whatsapp-webhook
      await supabase.from('profiles').update({
        subscription_status: 'canceled', canceled_at: new Date().toISOString(),
      }).eq('id', profile.id)
    }
  } catch (e) {
    console.error('[ELOS-ASAAS] erro ao processar:', event, JSON.stringify(e)?.slice(0, 300))
    // libera o evento para o Asaas poder reenviar e a nova tentativa valer
    await supabase.from('billing_events').delete().eq('event_id', eventId)
    return json({ error: 'process_error' }, 500)
  }

  return json({ ok: true, event })
})
