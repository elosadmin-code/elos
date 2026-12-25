// Guarda o texto das mensagens automáticas que o Elos manda (aviso de agenda, resumo das 7h30),
// para entender quando o usuário responde em cima delas ("coloca esse lembrete pra segunda").
export async function rememberAuto(supabase: any, userId: string, text: string, msgId: string | null, kind: 'auto' | 'out' = 'auto'): Promise<void> {
  try {
    const bytes = new TextEncoder().encode(JSON.stringify({ t: String(text).slice(0, 700) }))
    let bin = ''
    for (const b of bytes) bin += String.fromCharCode(b)
    const id = String(msgId ?? '').replace(/[^A-Za-z0-9_-]/g, '') || 'noid'
    await supabase.from('processed_messages').insert({ msg_key: `${kind}:${userId}:${id}:${btoa(bin)}` })
  } catch (_e) { /* melhor esforço */ }
}

// Tenta achar o id da mensagem enviada na resposta da API Omni (o formato pode variar)
export function sentId(j: any): string | null {
  try {
    const v = j?.id ?? j?._id ?? j?.messageId ?? j?.identifier ?? j?.contents?.[0]?.identifier ?? j?.data?.id ?? null
    return v ? String(v) : null
  } catch { return null }
}
