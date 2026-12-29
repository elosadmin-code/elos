// morning-digest — Elos
// Roda todo dia 7h30 (Brasilia) via pg_cron. Envia por WhatsApp:
// UMA mensagem por usuario por manha, com:
//   1) D+1: quem foi cadastrado nas ultimas 24h + pergunta do proximo passo (resposta em frase natural)
//   2) Retomadas: contatos com cadencia vencida (last_contacted_at + interval_days <= agora)
// Sem menu numerico: o usuario responde por texto ou audio ("me lembra do Fulano em 3 dias").
// Idempotente: usa a tabela processed_messages como trava (uma chave por envio).
// Deploy: supabase functions deploy morning-digest --no-verify-jwt --project-ref hiwrscxyclsovfbnzmwn

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { accessFor } from '../_shared/access.ts'
import { rememberAuto, sentId } from '../_shared/auto.ts'
import { emptyDayMessage } from '../_shared/emptyday.ts'

let lastSentId: string | null = null

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
)

const DAY = 86400000
const BRT_OFFSET = 3 * 3600000 // Brasilia = UTC-3

// Data (YYYY-MM-DD) no fuso de Brasilia
function brtDate(ms: number): string {
  return new Date(ms - BRT_OFFSET).toISOString().slice(0, 10)
}

// Reserva atomica: true so na primeira vez que a chave aparece
async function claim(key: string): Promise<boolean> {
  const { error } = await supabase.from('processed_messages').insert({ msg_key: key })
  if (!error) return true
  if (error.code === '23505') return false
  console.error('[ELOS-DIGEST] claim falhou:', JSON.stringify(error))
  return false // na duvida, nao envia (melhor perder um envio do que duplicar)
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

// Envio pela API Omni da Z-API (mesmo caminho do whatsapp-webhook)
async function sendWhatsApp(phone: string, message: string): Promise<boolean> {
  const channelId = Deno.env.get('ZAPI_INSTANCE_ID') || ''
  const secret = Deno.env.get('ZAPI_SECRET_KEY') || ''
  if (!channelId || !secret) {
    console.error('[ELOS-DIGEST] ZAPI_INSTANCE_ID ou ZAPI_SECRET_KEY ausente')
    return false
  }
  const recipient = phone.replace(/\D/g, '')
  const identifier = recipient.startsWith('55') ? recipient : `55${recipient}`
  if (isElosLine(identifier)) { console.warn('[ELOS-DIGEST] destino e o proprio Elos, nao envio'); return false }
  try {
    const res = await fetch(`https://api.omni.z-api.io/v1/channels/${channelId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${secret}` },
      body: JSON.stringify({
        recipient: { identifier },
        content: { type: 'TEXT', body: { message } },
      }),
    })
    lastSentId = null
    if (!res.ok) console.error('[ELOS-DIGEST] Z-API status', res.status, (await res.text()).slice(0, 300))
    else { try { lastSentId = sentId(await res.json()) } catch { /* sem corpo */ } }
    return res.ok
  } catch (e) {
    console.error('[ELOS-DIGEST] erro de rede Z-API:', String(e))
    return false
  }
}

// Corta a anotacao no fim de uma palavra (nunca no meio) e fecha com reticencias
function trimNote(text: string, max = 100): string {
  const t = text.replace(/\s+/g, ' ').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  const base = (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.\-]+$/, '')
  return base + '…'
}

const MAX_FRESH = 5
const MAX_DUE = 5
const DORMANT = '2099-12-31'
// Texto guardado com data relativa ("amanha", "sexta") fica velho: nao repetir depois de um dia
const REL_WORDS = /\b(hoje|amanh[ãa]|ontem|depois de amanh[ãa]|segunda|ter[çc]a|quarta|quinta|sexta|s[áa]bado|domingo|semana que vem|m[êe]s que vem|essa semana|esta semana)\b/i

function firstName(full: string): string {
  return (full || '').trim().split(/\s+/)[0] || full
}

function who(role: string | null, company: string | null): string {
  const w = [role, company].filter(Boolean).join(', ')
  return w ? ` (${w})` : ''
}

serve(async (req) => {
  if (req.method !== 'POST' && req.method !== 'GET') {
    return new Response('Method not allowed', { status: 405 })
  }

  // Protecao: so o pg_cron (que conhece o segredo) pode disparar
  const expected = Deno.env.get('CRON_SECRET') || ''
  if (!expected || req.headers.get('x-cron-secret') !== expected) {
    console.warn('[ELOS-DIGEST] segredo invalido')
    return new Response('Unauthorized', { status: 401 })
  }

  const now = Date.now()
  const today = brtDate(now)
  // Janela movel: tudo que foi cadastrado nas ultimas 24 horas (nao "ontem" pelo calendario).
  // Quem manda um contato de madrugada recebe o aviso no mesmo dia as 7h30; a trava d1:<contato> garante que ninguem aparece duas vezes.
  const yStart = new Date(now - DAY).toISOString()
  const yEnd = new Date(now).toISOString()

  let sent = 0
  let failed = 0
  let skipped = 0

  // Fila de espera: se abriu vaga (teto total menos perfis existentes), avisa quem esta esperando
  try {
    const capTotal = Number(Deno.env.get('INVITE_MAX_TOTAL') || 60)
    const { count: cAll } = await supabase.from('profiles').select('id', { count: 'exact', head: true })
    const free = capTotal - (cAll ?? 0)
    if (free > 0) {
      const { data: wl } = await supabase.from('invite_waitlist').select('phone').is('notified_at', null).order('created_at', { ascending: true }).limit(Math.min(free, 10))
      for (const w of wl ?? []) {
        const okSend = await sendWhatsApp(w.phone as string, 'Oi! Aqui é o Elos. Abriu uma vaga para você. Para entrar, é só tocar neste link e enviar a mensagem que já vem escrita:\n\nhttps://useelos.com/entrar\n\nVocê começa com 7 dias grátis, sem cartão.')
        if (okSend) await supabase.from('invite_waitlist').update({ notified_at: new Date().toISOString() }).eq('phone', w.phone as string)
      }
    }
  } catch (e) { console.error('[ELOS-DIGEST] fila de espera:', String(e)) }

  try {
    const { data: profiles, error: pErr } = await supabase
      .from('profiles')
      .select('id, whatsapp_number, subscription_status, trial_ends_at, paid_until, created_at')
      .not('whatsapp_number', 'is', null)
    if (pErr) throw pErr

    for (const profile of profiles ?? []) {
      const userId = profile.id as string
      const phone = profile.whatsapp_number as string
      if (!phone || isElosLine(phone)) continue
      if (!accessFor(profile as any, now).ok) { skipped++; continue } // sem acesso (teste acabou ou assinatura encerrada): sem resumo

      // ── Quem foi cadastrado nas ultimas 24 horas ─────────────────────────────────────────
      const { data: freshAll } = await supabase
        .from('contacts')
        .select('id, name, role, company')
        .eq('user_id', userId)
        .gte('created_at', yStart)
        .lt('created_at', yEnd)
        .order('created_at', { ascending: true })

      // ── Cadencias vencidas ────────────────────────────────────────────────
      const { data: cads } = await supabase
        .from('cadences')
        .select('contact_id, interval_days, last_contacted_at, remind_at, nag_count, last_nag_on, paused_until, nag_cycle, contacts(name, company)')
        .eq('user_id', userId)

      // Escada de insistencia: mostra 1 manha, pula a seguinte, mostra de novo no 3o dia, pausa 7 dias;
      // repete uma vez com pausa de 30 dias; depois fica dormente ate o usuario mexer no contato.
      const addDays = (ymd: string, n: number): string => brtDate(Date.parse(`${ymd}T12:00:00-03:00`) + n * DAY)
      const due = (cads ?? [])
        .filter((c: any) => c.interval_days && c.last_contacted_at)
        .map((c: any) => {
          const last = Date.parse(c.last_contacted_at)
          const byReminder = !!c.remind_at
          const isDue = byReminder ? brtDate(Date.parse(c.remind_at)) <= today : now >= last + c.interval_days * DAY
          let nagCount = Number(c.nag_count || 0)
          let cycle = Number(c.nag_cycle || 0)
          let show = isDue
          let dormant = false
          if (show && c.paused_until) {
            const pu = String(c.paused_until)
            if (pu > today) show = false
            else if (pu >= DORMANT.slice(0, 4) + '-01-01') { show = false }
            else { nagCount = 0; cycle += 1; if (cycle >= 2) { show = false; dormant = true } }
          }
          if (show && nagCount === 1 && c.last_nag_on && today < addDays(String(c.last_nag_on), 2)) show = false
          let next: any = null
          if (show) {
            if (nagCount === 0) next = { nag_count: 1, last_nag_on: today, nag_cycle: cycle, paused_until: null }
            else {
              const pause = cycle === 0 ? 7 : 30
              next = { nag_count: 2, last_nag_on: today, nag_cycle: cycle, paused_until: addDays(today, pause) }
            }
          } else if (dormant) next = { nag_count: 2, nag_cycle: cycle, paused_until: DORMANT }
          return {
            contactId: c.contact_id as string,
            name: (c.contacts?.name ?? 'Contato') as string,
            company: (c.contacts?.company ?? null) as string | null,
            daysSince: Math.floor((now - last) / DAY),
            byReminder,
            overdue: show,
            next,
            dormantOnly: dormant,
          }
        })
      // quem virou dormente nao aparece, mas o estado e gravado para nao recalcular
      for (const d of due.filter((x) => x.dormantOnly && x.next)) {
        await supabase.from('cadences').update(d.next).eq('contact_id', d.contactId).eq('user_id', userId)
      }
      const dueList = due.filter((c) => c.overdue)
        .sort((a, b) => (a.byReminder === b.byReminder ? b.daysSince - a.daysSince : a.byReminder ? -1 : 1))

      // ── Agenda de hoje (itens pessoais e compromissos), em ordem de horario ──────────────
      const dayStart = Date.parse(`${today}T00:00:00-03:00`)
      const { data: agendaRows } = await supabase
        .from('agenda_items')
        .select('title, event_at, all_day, contact_id')
        .eq('user_id', userId)
        .gte('event_at', new Date(dayStart).toISOString())
        .lt('event_at', new Date(dayStart + DAY).toISOString())
        .order('event_at', { ascending: true })
      const agendaToday = [...(agendaRows ?? [])].sort((a: any, b: any) =>
        (a.all_day === b.all_day ? Date.parse(a.event_at) - Date.parse(b.event_at) : a.all_day ? -1 : 1))

      const agendaNames: Record<string, string> = {}
      const agendaCids = [...new Set(agendaToday.map((x: any) => x.contact_id).filter(Boolean))]
      if (agendaCids.length > 0) {
        const { data: cn } = await supabase.from('contacts').select('id, name').in('id', agendaCids)
        for (const c of cn ?? []) agendaNames[c.id] = c.name
      }

      if ((freshAll ?? []).length === 0 && dueList.length === 0 && agendaToday.length === 0) {
        // Dia sem nada: mensagem de convite de uso (so em dia util, sabado condicional, nunca domingo). Mesma trava do resumo normal.
        try {
          const createdMs = Date.parse(String((profile as any).created_at ?? ''))
          if (Number.isFinite(createdMs) && now - createdMs < DAY) continue // acabou de entrar: o boas-vindas ja cuida
          const lastOf = async (table: string): Promise<number> => {
            const { data: r } = await supabase.from(table).select('created_at').eq('user_id', userId).order('created_at', { ascending: false }).limit(1)
            return r && r[0]?.created_at ? Date.parse(String(r[0].created_at)) : 0
          }
          const last = Math.max(await lastOf('contacts'), await lastOf('contact_history'), await lastOf('agenda_items'))
          const idleDays = last ? Math.floor((now - last) / DAY) : 99
          const { count: n7 } = await supabase.from('contacts').select('id', { count: 'exact', head: true }).eq('user_id', userId).gte('created_at', new Date(now - 7 * DAY).toISOString())
          const brtNow = new Date(now - 3 * 3600000)
          const msg = emptyDayMessage({ dow: brtNow.getUTCDay(), idleDays, dayIndex: Math.floor(brtNow.getTime() / DAY), newContacts7d: n7 ?? 0 })
          if (msg) {
            const ek = `digest:${userId}:${today}`
            if (await claim(ek)) {
              if (await sendWhatsApp(phone, msg.text)) {
                sent++
                await rememberAuto(supabase, userId, msg.text, lastSentId)
                await supabase.from('processed_messages').insert({ msg_key: `cta:${userId}:${today}:${msg.variant}` })
              } else {
                failed++
                await supabase.from('processed_messages').delete().eq('msg_key', ek)
              }
            } else { skipped++ }
          }
        } catch (e) { console.error('[ELOS-DIGEST] dia vazio:', String(e).slice(0, 200)) }
        continue
      }

      // Uma trava por usuario por dia: nunca manda duas mensagens na mesma manha
      const digestKey = `digest:${userId}:${today}`
      if (!(await claim(digestKey))) { skipped++; continue }

      // Cada cadastrado de ontem tem a sua trava (D+1 so acontece uma vez por contato)
      const claimedFresh: any[] = []
      for (const c of freshAll ?? []) {
        if (await claim(`d1:${c.id}`)) claimedFresh.push(c)
      }

      // Quem ja foi avisado no D+1 nao precisa aparecer de novo como atrasado hoje
      const dueAll = dueList.filter((d) => !claimedFresh.some((f) => f.id === d.contactId))
      const dueShown = dueAll.slice(0, MAX_DUE)
      const dueExtra = dueAll.length - dueShown.length

      if (claimedFresh.length === 0 && dueShown.length === 0 && agendaToday.length === 0) {
        await supabase.from('processed_messages').delete().eq('msg_key', digestKey)
        skipped++
        continue
      }

      const parts: string[] = [`Bom dia! Elos aqui.`]
      const dueParts: string[] = []

      if (claimedFresh.length > 0) {
        const shown = claimedFresh.slice(0, MAX_FRESH)
        const extra = claimedFresh.length - shown.length
        const list = shown.map((c) => `• *${c.name}*${who(c.role, c.company)}`).join('\n')
        const e1 = firstName(shown[0].name)
        const e2 = firstName((shown[1] ?? shown[0]).name)
        parts.push(
          `Nas últimas 24 horas você cadastrou:\n${list}${extra > 0 ? `\ne mais ${extra}` : ''}`,
          `Qual é o próximo passo? Me diga por texto ou áudio, por exemplo:\n` +
          `"me lembra do ${e1} em 3 dias"\n` +
          `"me ajuda a escrever pra ${e2}"`
        )
      }

      if (agendaToday.length > 0) {
        const hh = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
          .replace(':', 'h').replace(/h00$/, 'h')
        const aLines = agendaToday.map((a: any) => {
          const cn = a.contact_id && agendaNames[a.contact_id] ? ` (${agendaNames[a.contact_id]})` : ''
          return `• ${a.all_day ? 'Sem hora marcada' : hh(a.event_at)}: ${a.title}${cn}`
        })
        dueParts.push(`📅 *Hoje na sua agenda:*\n${aLines.join('\n')}`)
      }

      if (dueShown.length > 0) {
        const lines: string[] = []
        let di = 0
        for (const d of dueShown) {
          di++
          const { data: h } = await supabase
            .from('contact_history')
            .select('notes, next_step, contacted_at')
            .eq('contact_id', d.contactId)
            .order('contacted_at', { ascending: false })
            .limit(1)
            .maybeSingle()
          const note = (h?.notes ?? '').replace(/\s*\[msgid:[^\]]*\]/g, '').replace(/\s*\[ZAPI:[^\]]*\]/g, '').trim()
          let step = String((h as any)?.next_step ?? '').trim()
          let short = /^cadastrado via whatsapp/i.test(note) ? '' : trimNote(note, 120)
          const histAt = (h as any)?.contacted_at ? Date.parse((h as any).contacted_at) : 0
          const old = !histAt || now - histAt > DAY
          const ddmm = histAt ? new Date(histAt).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' }) : ''
          let tail = ''
          // Passo com data que ja passou: diz isso claramente em vez de repetir uma data velha como se fosse futura
          let pastDays = 0
          let pastLabel = ''
          {
            const dm = step.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/)
            if (dm) {
              const b = new Date(now - 3 * 3600000)
              const today0 = Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate())
              let yy = dm[3] ? (dm[3].length === 2 ? 2000 + Number(dm[3]) : Number(dm[3])) : b.getUTCFullYear()
              let cand = Date.UTC(yy, Number(dm[2]) - 1, Number(dm[1]))
              if (!dm[3] && cand - today0 > 180 * DAY) cand = Date.UTC(yy - 1, Number(dm[2]) - 1, Number(dm[1]))
              const diff = Math.round((today0 - cand) / DAY)
              if (diff >= 1 && diff < 400) { pastDays = diff; pastLabel = `${dm[1].padStart(2, '0')}/${dm[2].padStart(2, '0')}` }
            }
          }
          if (pastDays > 0) {
            tail = `. Previsto para ${pastLabel}, há ${pastDays} ${pastDays === 1 ? 'dia' : 'dias'}`
          } else if (old && ((step && REL_WORDS.test(step)) || (!step && short && REL_WORDS.test(short)))) {
            tail = ddmm ? `. Última conversa em ${ddmm}` : ''
          } else tail = step ? `. Próximo passo: ${step}` : short ? `. Última vez: ${short}` : ''
          const dias = d.daysSince === 1 ? 'dia' : 'dias'
          const head = d.byReminder ? 'lembrete que você pediu' : `${d.daysSince} ${dias} sem contato`
          lines.push(`${dueShown.length > 1 ? `${di}.` : '•'} *${d.name}*${d.company ? ` (${d.company})` : ''}, ${head}${tail}`)
        }
        const total = dueShown.length + Math.max(dueExtra, 0)
        dueParts.push(
          `${total === 1 ? 'Pedindo retomada hoje:' : `${total} relações pedindo retomada hoje:`}\n${lines.join('\n')}${dueExtra > 0 ? `\ne mais ${dueExtra} no painel` : ''}\n\n${dueShown.length > 1 ? 'Já falou? Responda com o número: *feito 1*, *adiar 1* (7 dias) ou *parar 1*.' : 'Já falou? Responda *feito*, *adiar* (7 dias) ou *parar*.'}`
        )
      }

      // Duas mensagens quando ha cadastrados E retomadas; uma so quando ha apenas um dos blocos
      let ok: boolean
      if (claimedFresh.length > 0 && dueParts.length > 0) {
        const t1 = parts.join('\n\n')
        ok = await sendWhatsApp(phone, t1)
        if (ok) {
          await rememberAuto(supabase, userId, t1, lastSentId)
          await new Promise((r) => setTimeout(r, 1500))
          const t2 = dueParts.join('\n\n')
          if (await sendWhatsApp(phone, t2)) await rememberAuto(supabase, userId, t2, lastSentId)
          else console.error('[ELOS-DIGEST] segunda mensagem falhou')
        }
      } else {
        const t3 = [...parts, ...dueParts].join('\n\n')
        ok = await sendWhatsApp(phone, t3)
        if (ok) await rememberAuto(supabase, userId, t3, lastSentId)
      }
      if (ok) {
        sent++
        // guarda a numeracao do resumo por 48h para as respostas "feito 1", "adiar 1", "parar 1"
        try {
          await supabase.from('processed_messages').delete().like('msg_key', `dg:${userId}:%`)
          const rows = dueShown.map((x: any, i: number) => ({ msg_key: `dg:${userId}:${i + 1}:${x.contactId}` }))
          if (rows.length > 0) await supabase.from('processed_messages').insert(rows)
        } catch (_e) { /* best effort */ }
        // Convite: a partir do 2o dia de uso, depois de ver valor. Ate 3 lembretes, com 12 dias entre eles, e so enquanto sobrar convite.
        try {
          const age = now - Date.parse(String((profile as any).created_at ?? ''))
          if (Number.isFinite(age) && age >= 2 * DAY) {
            const k = [`invtip:${userId}`, `invtip2:${userId}`, `invtip3:${userId}`]
            const { data: prev } = await supabase.from('processed_messages').select('msg_key, created_at').in('msg_key', k)
            const when = (key: string): number | null => {
              const r = (prev ?? []).find((x: any) => x.msg_key === key)
              return r ? Date.parse(String((r as any).created_at)) : null
            }
            const t1 = when(k[0]); const t2 = when(k[1]); const t3 = when(k[2])
            let tier = 0
            if (t1 === null) tier = 1
            else if (t2 === null && now - t1 >= 12 * DAY) tier = 2
            else if (t2 !== null && t3 === null && now - t2 >= 12 * DAY) tier = 3
            if (tier > 0) {
              const { data: inv } = await supabase.from('profiles').select('invites_left').eq('id', userId).maybeSingle()
              const left = (inv as any)?.invites_left ?? 3
              if (left > 0 && (await claim(k[tier - 1]))) {
                const tips = [
                  `Você tem ${left} ${left === 1 ? 'convite' : 'convites'} do Elos. Quem entra pelo seu link começa com 7 dias grátis, sem cartão.\n\nQuem vem à sua cabeça: um sócio, um cliente, um amigo empresário? Mande *convidar* e eu te passo o link.`,
                  `Ainda tem convite sobrando. Alguém que também vive de relacionamento ia gostar de ter o Elos? Mande *convidar* e o link vai pronto para encaminhar.`,
                  `Se o Elos já faz parte da sua rotina, um convite é um bom presente para alguém. Mande *convidar* quando quiser.`,
                ]
                const tip = tips[tier - 1]
                await new Promise((r) => setTimeout(r, 1500))
                if (await sendWhatsApp(phone, tip)) await rememberAuto(supabase, userId, tip, lastSentId)
              }
            }
          }
        } catch (_e) { /* convite e best effort */ }
        for (const d of dueShown) {
          if (d.next) await supabase.from('cadences').update(d.next).eq('contact_id', d.contactId).eq('user_id', userId)
        }
      } else {
        failed++
        // libera todas as travas para nova tentativa na proxima execucao
        await supabase.from('processed_messages').delete().eq('msg_key', digestKey)
        for (const c of claimedFresh) {
          await supabase.from('processed_messages').delete().eq('msg_key', `d1:${c.id}`)
        }
      }
    }

    return new Response(JSON.stringify({ ok: true, date: today, sent, failed, skipped }), {
      headers: { 'Content-Type': 'application/json' },
    })
  } catch (err) {
    console.error('[ELOS-DIGEST] erro geral:', String(err))
    return new Response(JSON.stringify({ error: String(err) }), { status: 500 })
  }
})
