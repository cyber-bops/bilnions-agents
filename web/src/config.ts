import type { Kind } from './Bilnion'

// How each agent is set up: its department, the Groq model it uses, its
// connectors and skills, and its default settings. Kept here until the backend
// stores them; changes made in the panel last until the page is reloaded.

export const DEPARTMENTS: { name: string; kinds: Kind[] }[] = [
  { name: 'Sales and growth', kinds: ['dome'] },
  { name: 'Operations', kinds: ['bean'] },
  { name: 'Finance', kinds: ['block'] },
  { name: 'Marketing', kinds: ['capsule'] },
]

// Models served by Groq (console.groq.com/docs/models)
export const MODELS = [
  { id: 'llama-3.3-70b-versatile', label: 'Smart', name: 'Llama 3.3 70B' },
  { id: 'openai/gpt-oss-120b', label: 'Smartest', name: 'GPT-OSS 120B' },
  { id: 'llama-3.1-8b-instant', label: 'Fastest', name: 'Llama 3.1 8B' },
  { id: 'qwen/qwen3-32b', label: 'Reasoning', name: 'Qwen3 32B' },
] as const

export type Connector = { name: string; tint: string; glyph: 'mail' | 'pin' | 'z' | 'bank' | 'card' | 'post' | 'chart' }
export type Skill = { name: string; icon: 'search' | 'mail' | 'clock' | 'file' | 'chart' | 'check' }

export type Config = { model: string; instructions: string; connectors: Connector[]; skills: Skill[]; approvals: boolean; schedule: string; dailyLimit: number }

const C = {
  email: { name: 'Email (usezome.com)', tint: '#4F6BFF', glyph: 'mail' },
  places: { name: 'Google Places', tint: '#21B46B', glyph: 'pin' },
  partners: { name: 'Zome partners', tint: '#FF5FCB', glyph: 'z' },
  ledger: { name: 'Zome ledger', tint: '#1F1F23', glyph: 'z' },
  bachs: { name: 'Bachs', tint: '#3B5BDB', glyph: 'bank' },
  kora: { name: 'Kora', tint: '#7048E8', glyph: 'card' },
  x: { name: 'X', tint: '#1F1F23', glyph: 'post' },
  linkedin: { name: 'LinkedIn', tint: '#0A66C2', glyph: 'post' },
  instagram: { name: 'Instagram', tint: '#E1306C', glyph: 'post' },
  analytics: { name: 'Analytics', tint: '#FF6A1F', glyph: 'chart' },
} satisfies Record<string, Connector>

export const CONFIG: Record<Kind, Config> = {
  dome: {
    model: 'llama-3.3-70b-versatile', instructions: '', approvals: true, schedule: 'Weekdays at 08:30', dailyLimit: 40,
    connectors: [C.places, C.email, C.partners],
    skills: [{ name: 'Prospect research', icon: 'search' }, { name: 'Outbound email', icon: 'mail' }, { name: 'Follow-ups', icon: 'clock' }, { name: 'Lead list hygiene', icon: 'check' }],
  },
  bean: {
    model: 'llama-3.3-70b-versatile', instructions: '', approvals: true, schedule: 'Every day at 09:00', dailyLimit: 60,
    connectors: [C.partners, C.email],
    skills: [{ name: 'Verification triage', icon: 'check' }, { name: 'Onboarding nudges', icon: 'mail' }, { name: 'Daily ops brief', icon: 'file' }],
  },
  block: {
    model: 'openai/gpt-oss-120b', instructions: '', approvals: true, schedule: 'Every day at 07:00', dailyLimit: 20,
    connectors: [C.ledger, C.bachs, C.kora],
    skills: [{ name: 'Reconciliation', icon: 'check' }, { name: 'Invoicing', icon: 'file' }, { name: 'Weekly report', icon: 'chart' }],
  },
  capsule: {
    model: 'llama-3.3-70b-versatile', instructions: '', approvals: true, schedule: 'Mondays at 10:00', dailyLimit: 10,
    connectors: [C.x, C.linkedin, C.instagram, C.analytics],
    skills: [{ name: 'Post writing', icon: 'file' }, { name: 'Ad monitor', icon: 'chart' }, { name: 'Funnel watch', icon: 'search' }],
  },
}
