// agenda-reminders — Elos
// Roda a cada 5 minutos via pg_cron. Avisa por WhatsApp os itens de agenda cujo notify_at ja chegou.
// Sem envio entre 22h e 6h (Brasilia): o que vencer nesse intervalo sai as 6h, se o compromisso ainda nao passou.
// Idempotente: trava agn:<id> em processed_messages.
// Deploy: supabase functions deploy agenda-reminders --no-verify-jwt --project-ref hiwrscxyclsovfbnzmwn

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { accessFor } from '../_shared/access.ts'
import { rememberAuto, sentId } from '../_shared/auto.ts'

let lastSentId: string | null = null

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

const BRT_OFFSET = 3 * 3600000

async function claim(key: string): Promise<boolean> {
  const { error } = await supabase.from('processed_messages').insert({ msg_key: key })
  if (!error) return true
  if (error.code === '23505') return false
  console.error('[ELOS-AGENDA] claim falhou:', JSON.stringify(error))
  return false
}

// Numero do proprio Elos: nunca recebe aviso (evita o Elos conversar sozinho)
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
  const recipient = phone.replace(/\D/g, '')
  const identifier = recipient.startsWith('55') ? recipient : `55${recipient}`
  if (isElosLine(identifier)) { console.warn('[ELOS-AGENDA] destino e o proprio Elos, nao envio'); return false }
  try {
    const res = await fetch(`https://api.omni.z-api.io/v1/channels/${channelId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${secret}` },
      body: JSON.stringify({ recipient: { identifier }, content: { type: 'TEXT', body: { message } } }),
    })
    lastSentId = null
    if (!res.ok) console.error('[ELOS-AGENDA] Z-API status', res.status, (await res.text()).slice(0, 300))
    else { try { const j = await res.json(); lastSentId = sentId(j); console.log('[ELOS-AGENDA] envio ok, id:', lastSentId ?? 'nao identificado', 'chaves:', Object.keys(j ?? {}).join(',')) } catch { /* sem corpo */ } }
    return res.ok
  } catch (e) {
    console.error('[ELOS-AGENDA] erro de rede Z-API:', String(e))
    return false
  }
}

function trimNote(text: string, max = 140): string {
  const t = text.replace(/\s*\[(msgid|ZAPI):[^\]]*\]/g, '').replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const sp = cut.lastIndexOf(' ')
  return (sp > 40 ? cut.slice(0, sp) : cut).replace(/[\s,;:.\-]+$/, '') + '…'
}

function hhmm(iso: string): string {
  return new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
    .replace(':', 'h').replace(/h00$/, 'h')
}

serve(async (req) => {
  const expected = Deno.env.get('CRON_SECRET') || ''
  if (!expected || req.headers.get('x-cron-secret') !== expected) {
    return new Response('Unauthorized', { status: 401 })
  }

  const now = Date.now()
  const brt = new Date(now - BRT_OFFSET)
  const minutesOfDay = brt.getUTCHours() * 60 + brt.getUTCMinutes()
  // Madrugada (22h as 6h): so avisos automaticos de antecedencia ficam em silencio.
  // Aviso que o usuario pediu na hora exata ("me avise as 22h") sempre sai.
  // Desligado a pedido do dono: todo aviso de agenda existe porque o usuario marcou, entao ele sai a qualquer hora.
  // Para voltar o silencio, mude QUIET_HOURS_ON para true.
  const QUIET_HOURS_ON = false
  const quiet = QUIET_HOURS_ON && (minutesOfDay >= 22 * 60 || minutesOfDay < 6 * 60)

  let sent = 0
  try {
    const { data: items, error } = await supabase
      .from('agenda_items')
      .select('id, user_id, contact_id, title, event_at, notify_at')
      .is('notified_at', null)
      .not('notify_at', 'is', null)
      .lte('notify_at', new Date(now).toISOString())
      .gt('event_at', new Date(now - 10 * 60000).toISOString())
      .order('notify_at', { ascending: true })
      .limit(50)
    if (error) throw error

    for (const it of items ?? []) {
      const exact = Date.parse(it.event_at) - Date.parse(it.notify_at) < 5 * 60000
      if (quiet && !exact) continue
      if (!(await claim(`agn:${it.id}`))) continue
      const { data: prof } = await supabase.from('profiles').select('whatsapp_number, subscription_status, trial_ends_at, paid_until').eq('id', it.user_id).maybeSingle()
      if (!prof?.whatsapp_number || isElosLine(prof.whatsapp_number)) continue
      if (!accessFor(prof as any, now).ok) continue // sem acesso: sem lembrete

      const diffMin = Math.round((Date.parse(it.event_at) - now) / 60000)
      const mins = Math.max(1, diffMin)
      const quando = mins >= 90 ? `daqui a ${Math.round(mins / 60)}h` : mins >= 60 ? 'daqui a 1h' : `daqui a ${mins} min`
      const lines = [`⏰ *${it.title}*`, diffMin <= 1 ? `Agora, às ${hhmm(it.event_at)}` : `${quando}, às ${hhmm(it.event_at)}`]

      if (it.contact_id) {
        const { data: c } = await supabase.from('contacts').select('name, company').eq('id', it.contact_id).maybeSingle()
        const { data: h } = await supabase.from('contact_history').select('notes, next_step')
          .eq('contact_id', it.contact_id).eq('user_id', it.user_id)
          .order('contacted_at', { ascending: false }).limit(3)
        const memo = (h ?? []).map((x: any) => String(x.notes ?? '')).find((n: string) => n.replace(/Cadastrado via WhatsApp\.?/g, '').trim().length > 0)
        if (c?.name) {
          lines.push('', `👤 ${c.name}${c.company ? ` (${c.company})` : ''}`)
          if (memo) lines.push(`📝 Última vez: ${trimNote(memo.replace(/Cadastrado via WhatsApp\.?/g, ''))}`)
        }
      }

      const ok = await sendWhatsApp(prof.whatsapp_number, lines.join('\n'))
      if (ok) {
        await rememberAuto(supabase, it.user_id, lines.join('\n'), lastSentId)
        await supabase.from('agenda_items').update({ notified_at: new Date().toISOString() }).eq('id', it.id)
        sent++
      } else {
        await supabase.from('processed_messages').delete().eq('msg_key', `agn:${it.id}`)
      }
    }
    return new Response(JSON.stringify({ ok: true, sent }), { headers: { 'Content-Type': 'application/json' } })
  } catch (e) {
    console.error('[ELOS-AGENDA] erro:', String(e))
    return new Response(JSON.stringify({ error: String(e) }), { status: 500, headers: { 'Content-Type': 'application/json' } })
  }
})
