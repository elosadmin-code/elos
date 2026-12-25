import { useState } from 'react'
import { supabase } from '../lib/supabase'
import './Login.css'

export default function Login({ linkError = false }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function handleSubmit(e) {
    e.preventDefault()
    setLoading(true)
    setError('')
    setMessage('')

    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) setError(translateError(error.message))
    } catch {
      setError('Erro inesperado. Tente novamente.')
    } finally {
      setLoading(false)
    }
  }

  function translateError(msg) {
    if (msg.includes('Invalid login credentials')) return 'Email ou senha incorretos.'
    if (msg.includes('Email not confirmed')) return 'Confirme seu email antes de entrar.'
    if (msg.includes('User already registered')) return 'Esse email já está cadastrado.'
    if (msg.includes('Password should be at least')) return 'A senha precisa ter pelo menos 6 caracteres.'
    return msg
  }

  return (
    <div className="login-bg">
      <div className="login-card">
        <div className="login-brand">
          <img
            src="/wordmark-brass.svg"
            alt="elos"
            className="login-wordmark"
          />
          <span className="login-tagline">relacionamento estratégico</span>
        </div>

        <form className="login-form" onSubmit={handleSubmit}>
          <input
            className="login-input"
            type="email"
            placeholder="seu@email.com"
            value={email}
            onChange={e => setEmail(e.target.value)}
            autoComplete="email"
            required
          />
          <input
            className="login-input"
            type="password"
            placeholder="Senha"
            value={password}
            onChange={e => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />

          {linkError && <p className="login-error">Esse link expirou ou já foi usado. Mande <strong>painel</strong> de novo para o Elos.</p>}
          {error && <p className="login-error">{error}</p>}
          {message && <p className="login-success">{message}</p>}

          <button className="login-btn" type="submit" disabled={loading}>
            {loading ? 'Aguarde...' : 'Entrar'}
          </button>
        </form>

        <p className="login-switch">
          Primeiro acesso ou esqueceu a senha? Mande <strong>painel</strong> para o Elos no WhatsApp e receba seu link. Depois, em Config, defina e-mail e senha.
        </p>
      </div>
    </div>
  )
}
