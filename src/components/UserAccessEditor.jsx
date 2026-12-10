import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../supabaseClient'
import { withTimeout } from '../utils/medicationStore'

const ROLE_OPTIONS = [
  { value: 'ADMIN', label: 'Admin', help: 'Can edit every label and manage users and roles.' },
  { value: 'PHARMACIST', label: 'Pharmacist', help: 'Can create and edit labels in the drug categories ticked below.' },
  { value: 'STAFF', label: 'Staff', help: 'Can create labels and edit only the labels they created.' },
  { value: 'GUEST', label: 'Guest (read-only)', help: 'Can view labels but cannot create or edit anything.' }
]

const sameList = (a, b) => {
  const x = [...(a || [])].sort()
  const y = [...(b || [])].sort()
  return x.length === y.length && x.every((v, i) => v === y[i])
}

/**
 * Admin-only: change a user's role and (for pharmacists) the drug categories they may edit.
 * Saves through the admin_set_user_access() database function, which re-checks that the
 * caller is an admin, so hiding this panel is not the only protection.
 */
export default function UserAccessEditor({ user, currentUser, onSaved }) {
  const currentRole = String(user.role || '').trim().toUpperCase()
  const roleIsValid = ROLE_OPTIONS.some((r) => r.value === currentRole)
  const isSelf = currentUser?.id === user.id

  const [role, setRole] = useState(roleIsValid ? currentRole : '')
  const [categories, setCategories] = useState(user.allowed_categories || [])
  const [groups, setGroups] = useState([])
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(null) // { type: 'ok' | 'error', text }

  useEffect(() => {
    let cancelled = false
    supabase.from('drug_groups').select('name').order('id', { ascending: true }).then(({ data }) => {
      if (!cancelled && data) setGroups(data.map((g) => g.name))
    })
    return () => { cancelled = true }
  }, [])

  const allCategories = categories.includes('*')
  const effectiveCategories = role === 'ADMIN' ? ['*'] : role === 'PHARMACIST' ? categories : []
  const changed = role !== currentRole || !sameList(effectiveCategories, user.allowed_categories || [])
  const pharmacistWithoutCategories = role === 'PHARMACIST' && categories.length === 0
  const help = useMemo(() => ROLE_OPTIONS.find((r) => r.value === role)?.help, [role])

  const toggleCategory = (name) => {
    setMessage(null)
    setCategories((prev) => {
      const base = prev.filter((c) => c !== '*')
      return base.includes(name) ? base.filter((c) => c !== name) : [...base, name]
    })
  }

  const save = async () => {
    if (!role || !changed || saving) return
    setSaving(true)
    setMessage(null)
    try {
      const { data, error } = await withTimeout(
        supabase.rpc('admin_set_user_access', {
          p_target_id: user.id,
          p_role: role,
          p_categories: effectiveCategories
        }),
        20000,
        'Saving the role'
      )
      if (error) throw new Error(error.message)
      onSaved?.({ ...user, role: data.role, allowed_categories: data.allowed_categories || [] })
      setCategories(data.allowed_categories || [])
      setMessage({
        type: 'ok',
        text: `Saved. ${user.name || 'The user'} needs to sign out and sign in again to get the new access.`
      })
    } catch (err) {
      setMessage({ type: 'error', text: err.message || String(err) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="uae-card" aria-labelledby="uae-title">
      <div className="uae-head">
        <h3 id="uae-title" className="uae-title">Role &amp; access</h3>
        <span className="uae-sub">Only admins can change this</span>
      </div>

      {!roleIsValid && (
        <div className="uae-warning">
          The current role <strong>“{user.role || 'empty'}”</strong> is not a valid role, so this user cannot save labels.
          Choose a role below and save.
        </div>
      )}

      <label className="uae-field">
        <span className="uae-label">Role</span>
        <select
          className="uae-select"
          value={role}
          disabled={isSelf || saving}
          onChange={(e) => { setRole(e.target.value); setMessage(null) }}
        >
          {!roleIsValid && <option value="" disabled>Choose a role…</option>}
          {ROLE_OPTIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
        </select>
      </label>
      {isSelf
        ? <p className="uae-help">You cannot change your own role. Ask another admin if needed.</p>
        : help && <p className="uae-help">{help}</p>}

      {role === 'PHARMACIST' && (
        <fieldset className="uae-cats" disabled={saving}>
          <legend className="uae-label">Drug categories this pharmacist can edit</legend>
          <label className="uae-check">
            <input
              type="checkbox"
              checked={allCategories}
              onChange={() => { setCategories(allCategories ? [] : ['*']); setMessage(null) }}
            />
            <span><strong>All categories</strong></span>
          </label>
          {groups.map((g) => (
            <label key={g} className={`uae-check ${allCategories ? 'muted' : ''}`}>
              <input
                type="checkbox"
                checked={allCategories || categories.includes(g)}
                disabled={allCategories}
                onChange={() => toggleCategory(g)}
              />
              <span>{g}</span>
            </label>
          ))}
          {pharmacistWithoutCategories && (
            <p className="uae-help warn">Tick at least one category, otherwise this pharmacist cannot create or edit any label.</p>
          )}
        </fieldset>
      )}

      {message && <div className={`uae-msg ${message.type}`}>{message.text}</div>}

      {!isSelf && (
        <div className="uae-actions">
          <button className="uap-btn uap-btn-primary" onClick={save} disabled={!role || !changed || saving}>
            {saving ? 'Saving…' : 'Save access'}
          </button>
        </div>
      )}
    </section>
  )
}
