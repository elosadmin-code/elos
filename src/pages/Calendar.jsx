import { useEffect, useMemo, useState, useCallback } from 'react'
import { supabase } from '../lib/supabase'
import './Calendar.css'

const TZ = 'America/Sao_Paulo'
const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb']
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

const fmtParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
function brParts(input) {
  const o = {}
  for (const p of fmtParts.formatToParts(new Date(input))) o[p.type] = p.value
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}` }
}
const pad = (n) => String(n).padStart(2, '0')
const keyOf = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`
function todayKey() { return brParts(Date.now()).date }
function niceTime(t) { const [h, m] = t.split(':'); return m === '00' ? `${Number(h)}h` : `${Number(h)}h${m}` }
function cap(t) { return t.charAt(0).toUpperCase() + t.slice(1) }
function longDay(key) {
  const [y, m, d] = key.split('-').map(Number)
  const wd = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return cap(`${wd}, ${d} de ${MONTHS[m - 1]}`)
}
function gridDays(year, month) {
  const first = new Date(Date.UTC(year, month, 1))
  const start = new Date(Date.UTC(year, month, 1 - first.getUTCDay()))
  const last = new Date(Date.UTC(year, month + 1, 0))
  const weeks = Math.ceil((first.getUTCDay() + last.getUTCDate()) / 7)
  const days = []
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(start.getTime() + i * 86400000)
    days.push({ key: keyOf(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), day: d.getUTCDate(), inMonth: d.getUTCMonth() === month })
  }
  return days
}
function iso(date, time) { return time ? `${date}T${time}:00-03:00` : `${date}T09:00:00-03:00` }

function normTxt(t) { return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase() }

// Busca por nome, sobrenome ou empresa; as opcoes aparecem num popup para clicar e vincular
function ContactPicker({ contacts, value, onChange }) {
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const sel = contacts.find((c) => c.id === value)
  const opts = useMemo(() => {
    const toks = normTxt(q).split(/\s+/).filter(Boolean)
    const list = toks.length
      ? contacts.filter((c) => { const h = normTxt(`${c.name} ${c.company || ''}`); return toks.every((t) => h.includes(t)) })
      : contacts
    return list.slice(0, 8)
  }, [q, contacts])
  if (sel) {
    return (
      <div className="cal-picked">
        <div className="cal-picked-name">{sel.name}{sel.company ? <span>, {sel.company}</span> : null}</div>
        <button type="button" className="cal-picked-x" aria-label="Remover vínculo" onClick={() => { onChange(''); setQ('') }}>×</button>
      </div>
    )
  }
  return (
    <div className="cal-picker">
      <input
        type="text" value={q} autoComplete="off" placeholder="Digite o nome ou a empresa (opcional)"
        onChange={(e) => { setQ(e.target.value); setOpen(true) }}
        onFocus={(e) => { setOpen(true); const el = e.target; if (window.innerWidth <= 640) setTimeout(() => { try { el.scrollIntoView({ block: 'start', behavior: 'smooth' }) } catch (_e) { /* ignora */ } }, 250) }}
        onBlur={() => setTimeout(() => setOpen(false), 120)}
      />
      {open && (
        <ul className="cal-picker-pop">
          {opts.length === 0 && <li className="cal-picker-empty">Ninguém com esse nome ou empresa</li>}
          {opts.map((c) => (
            <li key={c.id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(c.id); setQ(''); setOpen(false) }}>
                <span className="cal-picker-name">{c.name}</span>
                {c.company ? <span className="cal-picker-co">{c.company}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export default function Calendar({ contacts, userId, onSelectContact }) {
  const now = brParts(Date.now()).date.split('-').map(Number)
  const [cursor, setCursor] = useState({ y: now[0], m: now[1] - 1 })
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState(todayKey())
  const [editing, setEditing] = useState(null) // null | { id?, title, date, time, allDay, contactId, notify }
  const [confirmDel, setConfirmDel] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  const days = useMemo(() => gridDays(cursor.y, cursor.m), [cursor])
  const contactById = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts])
  const sortedContacts = useMemo(() => [...contacts].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')), [contacts])

  const load = useCallback(async () => {
    setLoading(true)
    const from = new Date(`${days[0].key}T00:00:00-03:00`).toISOString()
    const to = new Date(new Date(`${days[days.length - 1].key}T00:00:00-03:00`).getTime() + 86400000).toISOString()
    const { data, error: err } = await supabase.from('agenda_items')
      .select('id, title, event_at, all_day, contact_id, notify_at, notified_at')
      .gte('event_at', from).lt('event_at', to).order('event_at', { ascending: true }).limit(1000)
    if (err) setError('Não consegui carregar a agenda agora. Tente de novo em instantes.')
    else setItems(data || [])
    setLoading(false)
  }, [days])

  useEffect(() => { load() }, [load, reload])

  const byDay = useMemo(() => {
    const map = new Map()
    for (const it of items) {
      const k = brParts(it.event_at).date
      if (!map.has(k)) map.set(k, [])
      map.get(k).push({ ...it, time: it.all_day ? '' : brParts(it.event_at).time })
    }
    return map
  }, [items])

  const monthCount = items.filter((it) => {
    const [y, m] = brParts(it.event_at).date.split('-').map(Number)
    return y === cursor.y && m - 1 === cursor.m
  }).length

  function go(delta) {
    const d = new Date(Date.UTC(cursor.y, cursor.m + delta, 1))
    setCursor({ y: d.getUTCFullYear(), m: d.getUTCMonth() })
    setEditing(null); setConfirmDel(null)
  }
  function goToday() {
    const t = todayKey(); const [y, m] = t.split('-').map(Number)
    setCursor({ y, m: m - 1 }); setSelected(t); setEditing(null); setConfirmDel(null)
  }
  function startNew(dateKey) {
    setError(''); setConfirmDel(null)
    setEditing({ title: '', date: dateKey || selected, time: '09:00', allDay: false, contactId: '', notify: true })
  }
  function startEdit(it) {
    setError(''); setConfirmDel(null)
    const p = brParts(it.event_at)
    setEditing({ id: it.id, title: it.title || '', date: p.date, time: it.all_day ? '' : p.time, allDay: !!it.all_day, contactId: it.contact_id || '', notify: it.all_day ? false : !!it.notify_at })
  }

  async function save(e) {
    e.preventDefault()
    const title = editing.title.trim()
    if (!title) { setError('Escreva o que é o compromisso.'); return }
    if (!editing.date) { setError('Escolha o dia.'); return }
    if (!editing.allDay && !editing.time) { setError('Escolha a hora ou marque "Dia todo".'); return }
    setSaving(true); setError('')
    const eventIso = iso(editing.date, editing.allDay ? '' : editing.time)
    const eventMs = new Date(eventIso).getTime()
    let notifyAt = null
    if (!editing.allDay && editing.notify && eventMs - Date.now() > 10 * 60000) {
      notifyAt = new Date(Math.max(eventMs - 3600000, Date.now() + 60000)).toISOString()
    }
    const row = { title: title.slice(0, 160), event_at: new Date(eventIso).toISOString(), all_day: editing.allDay, contact_id: editing.contactId || null, notify_at: notifyAt, notified_at: null }
    const q = editing.id
      ? supabase.from('agenda_items').update(row).eq('id', editing.id)
      : supabase.from('agenda_items').insert({ ...row, user_id: userId })
    const { error: err } = await q
    setSaving(false)
    if (err) { setError('Não consegui salvar agora. Tente de novo.'); return }
    setSelected(editing.date)
    const [y, m] = editing.date.split('-').map(Number)
    if (y !== cursor.y || m - 1 !== cursor.m) setCursor({ y, m: m - 1 })
    setEditing(null)
    setReload((n) => n + 1)
  }

  async function remove(id) {
    setSaving(true)
    const { error: err } = await supabase.from('agenda_items').delete().eq('id', id)
    setSaving(false)
    setConfirmDel(null)
    if (err) { setError('Não consegui apagar agora. Tente de novo.'); return }
    setReload((n) => n + 1)
  }

  const tKey = todayKey()
  const dayItems = byDay.get(selected) || []

  return (
    <div className="page cal-page">
      <div className="cal-head">
        <div className="cal-head-left">
          <h1 className="page-title">Calendário</h1>
          <div className="cal-nav">
            <button className="cal-icon-btn" onClick={() => go(-1)} aria-label="Mês anterior">‹</button>
            <span className="cal-month">{MONTHS[cursor.m]} <span className="cal-year">{cursor.y}</span></span>
            <button className="cal-icon-btn" onClick={() => go(1)} aria-label="Próximo mês">›</button>
          </div>
        </div>
        <div className="cal-head-right">
          <span className="cal-count">{loading ? '' : `${monthCount} ${monthCount === 1 ? 'compromisso' : 'compromissos'} no mês`}</span>
          <button className="cal-ghost-btn" onClick={goToday}>Hoje</button>
          <button className="cal-primary-btn" onClick={() => startNew(selected)}>+ Novo</button>
        </div>
      </div>

      <div className="cal-layout">
        <div className="cal-board">
          <div className="cal-weekdays">{WEEK.map((w) => <div key={w}>{w}</div>)}</div>
          <div className="cal-grid">
            {days.map((d) => {
              const list = byDay.get(d.key) || []
              const isToday = d.key === tKey
              const isSel = d.key === selected
              const past = d.key < tKey
              return (
                <button key={d.key} className={`cal-cell${d.inMonth ? '' : ' out'}${isToday ? ' today' : ''}${isSel ? ' sel' : ''}${past ? ' past' : ''}`}
                  onClick={() => { setSelected(d.key); setEditing(null); setConfirmDel(null) }}>
                  <span className="cal-daynum">{d.day}</span>
                  <span className="cal-chips">
                    {list.slice(0, 3).map((it) => (
                      <span key={it.id} className={`cal-chip${it.contact_id ? ' linked' : ''}${it.all_day ? ' allday' : ''}`}>
                        {it.time && <b>{niceTime(it.time)}</b>} {it.title}
                      </span>
                    ))}
                    {list.length > 3 && <span className="cal-more">+{list.length - 3}</span>}
                  </span>
                  {list.length > 0 && <span className="cal-dots" aria-hidden="true">{list.slice(0, 4).map((it) => <i key={it.id} className={it.contact_id ? 'linked' : ''} />)}</span>}
                </button>
              )
            })}
          </div>
        </div>

        <aside className="cal-panel">
          <div className="cal-panel-head">
            <div>
              <div className="cal-panel-day">{longDay(selected)}</div>
              <div className="cal-panel-sub">{selected === tKey ? 'Hoje' : selected < tKey ? 'Já passou' : 'Próximo'} · {dayItems.length} {dayItems.length === 1 ? 'compromisso' : 'compromissos'}</div>
            </div>
            {!editing && <button className="cal-ghost-btn" onClick={() => startNew(selected)}>+ Novo</button>}
          </div>

          {error && <div className="cal-error">{error}</div>}

          {editing ? (
            <form className="cal-form" onSubmit={save}>
              <label>O que é
                <input autoFocus value={editing.title} maxLength={160} placeholder="Ex.: Reunião com o Guilherme" onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
              </label>
              <div className="cal-row">
                <label>Dia
                  <input type="date" value={editing.date} onChange={(e) => setEditing({ ...editing, date: e.target.value })} />
                </label>
                <label>Hora
                  <input type="time" value={editing.time} disabled={editing.allDay} onChange={(e) => setEditing({ ...editing, time: e.target.value })} />
                </label>
              </div>
              <label className="cal-check">
                <input type="checkbox" checked={editing.allDay} onChange={(e) => setEditing({ ...editing, allDay: e.target.checked, notify: e.target.checked ? false : editing.notify, time: e.target.checked ? '' : editing.time })} />
                Dia todo (aparece no resumo das 7h30)
              </label>
              <div className="cal-field">
                <span>Com quem</span>
                <ContactPicker contacts={sortedContacts} value={editing.contactId} onChange={(id) => setEditing({ ...editing, contactId: id })} />
              </div>
              <label className="cal-check">
                <input type="checkbox" checked={editing.notify && !editing.allDay} disabled={editing.allDay} onChange={(e) => setEditing({ ...editing, notify: e.target.checked })} />
                Me avisar no WhatsApp 1h antes
              </label>
              <div className="cal-form-actions">
                <button type="submit" className="cal-primary-btn" disabled={saving}>{saving ? 'Salvando...' : editing.id ? 'Salvar' : 'Criar compromisso'}</button>
                <button type="button" className="cal-ghost-btn" onClick={() => { setEditing(null); setError('') }}>Cancelar</button>
              </div>
            </form>
          ) : dayItems.length === 0 ? (
            <div className="cal-empty">
              <div className="cal-empty-title">Nada marcado para este dia</div>
              <div className="cal-empty-sub">Crie aqui ou mande por WhatsApp: "reunião com o João quinta às 15h".</div>
            </div>
          ) : (
            <ul className="cal-list">
              {dayItems.map((it) => {
                const c = it.contact_id ? contactById.get(it.contact_id) : null
                const isPast = new Date(it.event_at).getTime() < Date.now()
                return (
                  <li key={it.id} className={`cal-item${isPast ? ' done' : ''}`}>
                    <div className="cal-item-time">{it.all_day ? 'Dia todo' : niceTime(it.time)}</div>
                    <div className="cal-item-body">
                      <div className="cal-item-title">{it.title}</div>
                      {c && <button className="cal-item-contact" onClick={() => onSelectContact(c)}>{c.name}{c.company ? `, ${c.company}` : ''}</button>}
                      <div className="cal-item-meta">
                        {it.notified_at ? 'Aviso enviado no WhatsApp' : it.notify_at ? 'Aviso no WhatsApp 1h antes' : it.all_day ? 'Entra no resumo das 7h30' : 'Sem aviso'}
                      </div>
                    </div>
                    <div className="cal-item-actions">
                      {confirmDel === it.id ? (
                        <>
                          <button className="cal-danger-btn" disabled={saving} onClick={() => remove(it.id)}>Apagar</button>
                          <button className="cal-ghost-btn" onClick={() => setConfirmDel(null)}>Não</button>
                        </>
                      ) : (
                        <>
                          <button className="cal-icon-btn small" onClick={() => startEdit(it)} aria-label="Editar">✎</button>
                          <button className="cal-icon-btn small" onClick={() => setConfirmDel(it.id)} aria-label="Apagar">🗑</button>
                        </>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </aside>
      </div>
    </div>
  )
}
