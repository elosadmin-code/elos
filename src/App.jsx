import { useState, useEffect } from 'react'
import { supabase } from './lib/supabase'
import Login from './pages/Login'
import Sidebar from './components/Sidebar'
import Dashboard from './pages/Dashboard'
import Contacts from './pages/Contacts'
import Cadences from './pages/Cadences'
import Calendar from './pages/Calendar'
import Settings from './pages/Settings'
import ContactDrawer from './components/ContactDrawer'
import './App.css'

export default function App() {
  const [session, setSession] = useState(undefined)
  const [page, setPage] = useState('dashboard')
  const [contacts, setContacts] = useState([])
  const [contactsLoading, setContactsLoading] = useState(true)
  const [selectedContact, setSelectedContact] = useState(null)
  const [linkError, setLinkError] = useState(false)

  useEffect(() => {
    async function init() {
      // link de acesso enviado pelo Elos no WhatsApp (uso unico)
      const th = new URLSearchParams(window.location.search).get('th')
      if (th) {
        window.history.replaceState({}, '', window.location.pathname)
        const { error } = await supabase.auth.verifyOtp({ token_hash: th, type: 'magiclink' })
        if (error) setLinkError(true)
      }
      const { data: { session } } = await supabase.auth.getSession()
      setSession(session)
      if (session) loadContacts()
      else setContactsLoading(false)
    }
    init()

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session)
      if (session) loadContacts()
      else {
        setContacts([])
        setContactsLoading(false)
      }
    })

    return () => subscription.unsubscribe()
  }, [])

  async function loadContacts() {
    setContactsLoading(true)
    try {
      const { data, error } = await supabase
        .from('contacts')
        .select('*, cadences(*), contact_history(*)')
        .order('name')
      if (!error) setContacts(data || [])
    } catch (err) {
      console.error('Error loading contacts:', err)
    } finally {
      setContactsLoading(false)
    }
  }

  if (session === undefined) {
    return (
      <div className="loading-screen">
        <div className="spinner" />
      </div>
    )
  }

  if (!session) {
    return <Login linkError={linkError} />
  }

  return (
    <div className="app-shell">
      <Sidebar page={page} onNavigate={setPage} user={session.user} />
      <main className="app-main">
        {page === 'dashboard' && (
          <Dashboard
            contacts={contacts}
            loading={contactsLoading}
            onSelectContact={setSelectedContact}
            onNavigate={setPage}
          />
        )}
        {page === 'contacts' && (
          <Contacts
            contacts={contacts}
            loading={contactsLoading}
            onSelectContact={setSelectedContact}
            onAdd={() => setSelectedContact({ isNew: true })}
          />
        )}
        {page === 'cadences' && (
          <Cadences
            contacts={contacts}
            loading={contactsLoading}
            onSelectContact={setSelectedContact}
          />
        )}
        {page === 'calendar' && (
          <Calendar
            contacts={contacts}
            userId={session.user.id}
            onSelectContact={setSelectedContact}
          />
        )}
        {page === 'settings' && (
          <Settings user={session.user} />
        )}
      </main>
      <ContactDrawer
        contact={selectedContact}
        onClose={() => setSelectedContact(null)}
        onRefresh={loadContacts}
        userId={session.user.id}
      />
    </div>
  )
}
