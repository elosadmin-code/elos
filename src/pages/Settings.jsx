import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import './Settings.css'

export default function Settings({ user }) {
  const [whatsapp, setWhatsapp] = useState('')
  const [savingWa, setSavingWa] = useState(false)
  const [waMsg, setWaMsg] = useState('')
  const [loadingProfile, setLoadingProfile] = useState(true)

  useEffect(() => {
    async function loadProfile() {
      const { data } = await supabase
        .from('profiles')
        .select('whatsapp_number')
        .eq('id', user.id)
        .maybeSingle()
      if (data?.whatsapp_number) setWhatsapp(data.whatsapp_number)
      setLoadingProfile(false)
    }
    if (user?.id) loadProfile()
  }, [user?.id])

  async function handleSaveWhatsapp(e) {
    e.preventDefault()
    setSavingWa(true)
    setWaMsg('')
    try {
      const clean = whatsapp.replace(/\D/g, '')
      if (clean.length < 10 || clean.length > 13) {
        setWaMsg('Número inválido. Use o formato: 5511999998888')
        setSavingWa(false)
        return
      }
      const { error } = await supabase
        .from('profiles')
        .upsert({ id: user.id, whatsapp_number: clean }, { onConflict: 'id' })
      if (error) {
        setWaMsg('Erro: ' + error.message)
      } else {
        setWaMsg('Número salvo com sucesso!')
        setTimeout(() => setWaMsg(''), 3000)
      }
    } finally {
      setSavingWa(false)
    }
  }

  const hasRealEmail = !!user?.email && !user.email.endsWith('.invalid')
  const [credEmail, setCredEmail] = useState('')
  const [credPass, setCredPass] = useState('')
  const [savingCred, setSavingCred] = useState(false)
  const [credMsg, setCredMsg] = useState({ type: '', text: '' })

  useEffect(() => {
    if (hasRealEmail) setCredEmail(user.email)
  }, [hasRealEmail, user?.email])

  async function handleSaveCred(e) {
    e.preventDefault()
    setCredMsg({ type: '', text: '' })
    if (credPass.length < 6) {
      setCredMsg({ type: 'error', text: 'A senha precisa ter pelo menos 6 caracteres.' })
      return
    }
    setSavingCred(true)
    try {
      const { data, error } = await supabase.functions.invoke('set-credentials', {
        body: { email: credEmail, password: credPass },
      })
      if (error || data?.error) {
        let msg = data?.error
        if (!msg && error?.context?.json) {
          try { msg = (await error.context.json())?.error } catch (_e) { /* sem corpo */ }
        }
        setCredMsg({ type: 'error', text: msg || 'Não consegui salvar agora. Tente de novo.' })
      } else {
        setCredPass('')
        setCredMsg({ type: 'success', text: 'Pronto! Da próxima vez entre com este e-mail e essa senha.' })
        await supabase.auth.refreshSession()
      }
    } catch (_e) {
      setCredMsg({ type: 'error', text: 'Não consegui salvar agora. Tente de novo.' })
    } finally {
      setSavingCred(false)
    }
  }

  async function handleLogout() {
    await supabase.auth.signOut()
  }

  return (
    <div className="page">
      <div className="page-header">
        <h1 className="page-title">Configurações</h1>
      </div>

      {/* Acesso ao painel */}
      <div className="settings-section">
        <h2 className="settings-section-title">Entrar com e-mail e senha</h2>
        <div className="settings-card">
          <div className="settings-wa-block">
            <p className="settings-wa-desc">
              {hasRealEmail
                ? 'Troque sua senha quando quiser. Mínimo de 6 caracteres, sem exigência de letra maiúscula, número ou símbolo.'
                : 'Defina um e-mail e uma senha para entrar no painel sem depender do link do WhatsApp. Mínimo de 6 caracteres, sem exigência de letra maiúscula, número ou símbolo.'}
            </p>
            <form className="settings-cred-form" onSubmit={handleSaveCred}>
              <input
                className="settings-wa-input"
                type="email"
                inputMode="email"
                autoComplete="username"
                placeholder="seu@email.com"
                value={credEmail}
                onChange={(e) => setCredEmail(e.target.value)}
                required
              />
              <input
                className="settings-wa-input"
                type="password"
                autoComplete="new-password"
                placeholder="Nova senha"
                value={credPass}
                onChange={(e) => setCredPass(e.target.value)}
                required
              />
              <button className="settings-wa-btn" type="submit" disabled={savingCred || !credEmail || !credPass}>
                {savingCred ? 'Salvando...' : 'Salvar'}
              </button>
            </form>
            {credMsg.text && <p className={`settings-wa-msg ${credMsg.type}`}>{credMsg.text}</p>}
          </div>
        </div>
      </div>

      {/* WhatsApp */}
      <div className="settings-section">
        <h2 className="settings-section-title">WhatsApp</h2>
        <div className="settings-card">
          <div className="settings-wa-block">
            <p className="settings-wa-desc">
              Número de WhatsApp que você usa para mandar mensagens de voz e texto para o Elos.
              Use o formato com DDI: <strong>5511999998888</strong>
            </p>
            {loadingProfile ? (
              <p className="settings-hint">Carregando...</p>
            ) : (
              <form className="settings-wa-form" onSubmit={handleSaveWhatsapp}>
                <input
                  className="settings-wa-input"
                  type="tel"
                  value={whatsapp}
                  onChange={e => setWhatsapp(e.target.value)}
                  placeholder="5511999998888"
                />
                <button className="settings-wa-btn" type="submit" disabled={savingWa || !whatsapp.trim()}>
                  {savingWa ? 'Salvando...' : 'Salvar'}
                </button>
              </form>
            )}
            {waMsg && <p className={'settings-wa-msg' + (waMsg.startsWith('Erro') ? ' error' : ' success')}>{waMsg}</p>}
          </div>
        </div>
      </div>

      {/* Conta */}
      <div className="settings-section">
        <h2 className="settings-section-title">Conta</h2>
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-label">E-mail</span>
            <span className="settings-value">{user?.email}</span>
          </div>
          <div className="settings-row">
            <span className="settings-label">ID</span>
            <span className="settings-value settings-mono">{user?.id?.slice(0, 8)}…</span>
          </div>
        </div>
      </div>

      {/* Sobre */}
      <div className="settings-section">
        <h2 className="settings-section-title">Sobre</h2>
        <div className="settings-card">
          <div className="settings-row">
            <span className="settings-label">Versão</span>
            <span className="settings-value">0.1.0 — beta</span>
          </div>
          <div className="settings-row">
            <span className="settings-label">Produto</span>
            <span className="settings-value">Elos CRM</span>
          </div>
        </div>
      </div>

      {/* Zona de perigo */}
      <div className="settings-section">
        <h2 className="settings-section-title settings-danger-title">Zona de perigo</h2>
        <div className="settings-card settings-danger-card">
          <div className="settings-row settings-row-action">
            <div>
              <div className="settings-label">Sair da conta</div>
              <div className="settings-hint">Você precisará fazer login novamente.</div>
            </div>
            <button className="btn-danger" onClick={handleLogout}>Sair</button>
          </div>
        </div>
      </div>
    </div>
  )
}
