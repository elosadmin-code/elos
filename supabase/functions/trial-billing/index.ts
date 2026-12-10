// trial-billing — Elos
// Roda todo dia as 9h (Brasilia) via pg_cron. Avisa quem esta no 4o dia do teste gratis (7 dias, faltando ~3 dias) e pergunta o plano.
// Quem responde "mensal" ou "anual" recebe o link de pagamento do Asaas (tratado no whatsapp-webhook).
// Idempotente: uma pergunta por usuario (coluna trial_ask_sent_at e trava em processed_messages).
// Deploy: supabase functions deploy trial-billing --no-verify-jwt --project-ref hiwrscxyclsovfbnzmwn

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { accessFor } from '../_shared/access.ts'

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

async function claim(key: string): Promise<boolean> {
  const { error } = await supabase.from('processed_messages').insert({ msg_key: key })
  if (!error) return true
  if (error.code === '23505') return false
  console.error('[ELOS-TRIAL] claim falhou:', JSON.stringify(error))
  return false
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
    if (!res.ok) console.error('[ELOS-TRIAL] Z-API status', res.status)
    return res.ok
  } catch (_e) {
    return false
  }
}

serve(async (req) => {
  if (req.method !== 'POST' && req.method !== 'GET') return new Response('Method not allowed', { status: 405 })
  const expected = Deno.env.get('CRON_SECRET') || ''
  if (!expected || req.headers.get('x-cron-secret') !== expected) {
    console.warn('[ELOS-TRIAL] segredo invalido')
    return new Response('Unauthorized', { status: 401 })
  }

  const now = Date.now()
  // avisa no 4o dia do teste: faltando ate 3 dias e meio (84h), para a decisao nao ficar pressionada
  const limit = new Date(now + 84 * 3600000).toISOString()
  let sent = 0
  let failed = 0

  try {
    const { data: rows, error } = await supabase.from('profiles')
      .select('id, whatsapp_number, subscription_status, trial_ends_at, paid_until')
      .eq('subscription_status', 'trialing')
      .is('trial_ask_sent_at', null)
      .not('whatsapp_number', 'is', null)
      .lte('trial_ends_at', limit)
      .limit(50)
    if (error) throw error

    for (const p of rows ?? []) {
      // so avisa quem ainda esta dentro do teste (quem ja passou do prazo recebe o aviso no proximo contato, pelo porteiro)
      if (!accessFor(p, now).ok) continue
      if (!(await claim(`trialask:${p.id}`))) continue

      const daysLeft = Math.max(0, Math.ceil((Date.parse(p.trial_ends_at as string) - now) / 86400000))
      const prazo = daysLeft <= 0 ? 'termina hoje' : daysLeft === 1 ? 'termina amanhã' : `termina em ${daysLeft} dias`
      const msg =
        `Oi! Seu teste grátis do Elos ${prazo}. Pra continuar sem interrupção, escolha o plano:\n\n` +
        `*ANUAL*: R$ 577 por ano (você economiza R$ 107)\n*MENSAL*: R$ 57 por mês\n\n` +
        `É só responder *anual* ou *mensal* que eu te mando o link de pagamento. Você paga por Pix ou cartão e pode cancelar quando quiser, por aqui mesmo. Seus contatos continuam guardados.`
      const ok = await sendWhatsApp(p.whatsapp_number as string, msg)
      if (ok) {
        await supabase.from('profiles').update({ trial_ask_sent_at: new Date().toISOString() }).eq('id', p.id)
        sent++
      } else {
        // libera a trava para tentar de novo amanha
        await supabase.from('processed_messages').delete().eq('msg_key', `trialask:${p.id}`)
        failed++
      }
    }
  } catch (e) {
    console.error('[ELOS-TRIAL] erro:', JSON.stringify(e)?.slice(0, 300))
    return new Response(JSON.stringify({ error: 'failed', sent, failed }), { status: 500 })
  }

  console.log(`[ELOS-TRIAL] enviados=${sent} falhas=${failed}`)
  return new Response(JSON.stringify({ ok: true, sent, failed }), { headers: { 'Content-Type': 'application/json' } })
})
