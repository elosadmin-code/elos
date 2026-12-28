// set-credentials — Elos
// Permite que o usuario logado defina e-mail e senha para entrar no painel sem depender do link do WhatsApp.
// Regra de senha deliberadamente simples: minimo de 6 caracteres, sem exigir maiuscula, numero ou simbolo.
// Deploy: supabase functions deploy set-credentials --no-verify-jwt (a funcao valida o token do usuario por conta propria)

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)

const ALLOWED_ORIGINS = ['https://app.useelos.com', 'http://localhost:5173']
const corsFor = (req: Request) => {
  const o = req.headers.get('Origin') || ''
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(o) ? o : ALLOWED_ORIGINS[0],
    'Vary': 'Origin',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  }
}
let cors: Record<string, string> = corsFor(new Request('http://x'))
const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

serve(async (req) => {
  cors = corsFor(req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return reply(405, { error: 'Metodo nao permitido.' })

  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  if (!token) return reply(401, { error: 'Entre no painel primeiro.' })
  const { data: u, error: uErr } = await supabase.auth.getUser(token)
  if (uErr || !u?.user) return reply(401, { error: 'Sessao invalida. Entre de novo.' })

  let body: any = {}
  try { body = await req.json() } catch { /* corpo vazio */ }
  const email = String(body.email ?? '').trim().toLowerCase()
  const password = String(body.password ?? '')

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.endsWith('.invalid')) return reply(400, { error: 'Digite um e-mail valido.' })
  if (password.length < 6) return reply(400, { error: 'A senha precisa ter pelo menos 6 caracteres.' })
  if (password.length > 72) return reply(400, { error: 'A senha pode ter no maximo 72 caracteres.' })

  const { error } = await supabase.auth.admin.updateUserById(u.user.id, { email, password, email_confirm: true })
  if (error) {
    const m = (error.message || '').toLowerCase()
    if (m.includes('already') || m.includes('registered') || m.includes('exists')) return reply(409, { error: 'Esse e-mail ja esta em uso por outra conta.' })
    if (m.includes('password')) return reply(400, { error: 'Senha recusada. Tente uma com pelo menos 6 caracteres.' })
    console.error('[ELOS-CRED] falhou:', error.message)
    return reply(500, { error: 'Nao consegui salvar agora. Tente de novo.' })
  }
  console.log('[ELOS-CRED] credenciais definidas, userId:', u.user.id)

  // Aviso de seguranca pelo WhatsApp (canal verificado) + registro de auditoria. Best effort: nunca bloqueia a resposta.
  try {
    const when = new Date().toISOString()
    await supabase.from('processed_messages').insert({ msg_key: `cred:${u.user.id}:${when}` })
    const { data: pf } = await supabase.from('profiles').select('whatsapp_number').eq('id', u.user.id).maybeSingle()
    const num = String(pf?.whatsapp_number || '').replace(/\D/g, '')
    const channelId = Deno.env.get('ZAPI_INSTANCE_ID') || ''
    const secret = Deno.env.get('ZAPI_SECRET_KEY') || ''
    if (num && channelId && secret) {
      const ident = num.startsWith('55') ? num : `55${num}`
      const hora = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })
      await fetch(`https://api.omni.z-api.io/v1/channels/${channelId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${secret}` },
        body: JSON.stringify({ recipient: { identifier: ident }, content: { type: 'TEXT', body: { message: `Você definiu um e-mail e uma senha para entrar no painel do Elos (${hora}).\n\nA partir de agora, é só acessar app.useelos.com. Não foi você? Me responda aqui e eu cuido disso.` } } }),
      })
    }
  } catch (e) { console.error('[ELOS-CRED] aviso falhou:', String(e).slice(0, 200)) }
  return reply(200, { ok: true, email })
})
