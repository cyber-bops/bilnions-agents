// A small CSV reader (quotes, doubled quotes, commas and newlines inside quotes).
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cell = '', q = false
  const s = text.replace(/^﻿/, '')
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') q = false
      else cell += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((c) => c.trim())) rows.push(row)
      row = []
    } else cell += ch
  }
  row.push(cell)
  if (row.some((c) => c.trim())) rows.push(row)
  return rows
}

// Which column holds what, from the header row.
const HEADERS: Record<string, string[]> = {
  business: ['business', 'company', 'clinic', 'organisation', 'organization', 'business name'],
  name: ['name', 'contact', 'contact name', 'person'],
  email: ['email', 'email address', 'e-mail'],
  phone: ['phone', 'phone number', 'telephone', 'mobile'],
  area: ['area', 'address', 'location', 'city'],
  website: ['website', 'site', 'url'],
}

export type ContactIn = { business: string; name?: string; email?: string; phone?: string; area?: string; website?: string }

export function contactsFromCsv(text: string): { rows: ContactIn[]; error?: string } {
  const all = parseCsv(text)
  if (all.length < 2) return { rows: [], error: 'The file needs a header row and at least one contact.' }
  const head = all[0].map((h) => h.trim().toLowerCase())
  const col: Record<string, number> = {}
  for (const [field, names] of Object.entries(HEADERS)) {
    const i = head.findIndex((h) => names.includes(h))
    if (i >= 0) col[field] = i
  }
  if (col.business === undefined && col.name === undefined) return { rows: [], error: 'Add a "business" column (or "name").' }
  const get = (r: string[], f: string) => (col[f] === undefined ? undefined : (r[col[f]] ?? '').trim() || undefined)
  const rows = all.slice(1).map((r) => ({
    business: (get(r, 'business') ?? get(r, 'name'))!, name: col.business === undefined ? undefined : get(r, 'name'),
    email: get(r, 'email'), phone: get(r, 'phone'), area: get(r, 'area'), website: get(r, 'website'),
  })).filter((r) => r.business)
  return { rows }
}
