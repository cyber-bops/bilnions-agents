import type { Kind } from './Bilnion'

// How each agent is set up: its department, the Groq model it uses, its
// connectors and skills, and its default settings. Kept here until the backend
// stores them; changes made in the panel last until the page is reloaded.

export const DEPARTMENTS: { name: string; kinds: Kind[] }[] = [
  { name: 'Sales and growth', kinds: ['dome'] },
  { name: 'Operations', kinds: ['bean'] },
  { name: 'Finance', kinds: ['block'] },
  { name: 'Marketing', kinds: ['capsule'] },
  { name: 'Meetings', kinds: ['clock'] },
]

// Models served by Groq (console.groq.com/docs/models)
export const MODELS = [
  { id: 'openai/gpt-oss-120b', label: 'Smartest', name: 'GPT-OSS 120B' },
  { id: 'qwen/qwen3.8-27b', label: 'Balanced', name: 'Qwen 3.8 27B' },
  { id: 'openai/gpt-oss-20b', label: 'Fastest', name: 'GPT-OSS 20B' },
] as const

export type Connector = { name: string; tint: string; glyph: 'mail' | 'pin' | 'z' | 'bank' | 'card' | 'post' | 'chart'; logo?: string }
export type Skill = { name: string; icon: 'search' | 'mail' | 'clock' | 'file' | 'chart' | 'check' }

export type Config = { model: string; instructions: string; connectors: Connector[]; skills: Skill[]; approvals: boolean; schedule: string; dailyLimit: number }

const C = {
  email: { name: 'Email (usezome.com)', tint: '#4F6BFF', glyph: 'mail', logo: '/logos/resend.svg' },
  places: { name: 'OpenStreetMap', tint: '#21B46B', glyph: 'pin', logo: '/logos/openstreetmap.svg' },
  web: { name: 'Web search', tint: '#3B5BDB', glyph: 'pin', logo: '/logos/web.svg' },
  partners: { name: 'Zome partners', tint: '#FF5FCB', glyph: 'z', logo: '/logos/zome.svg' },
  ledger: { name: 'Zome ledger', tint: '#1F1F23', glyph: 'z', logo: '/logos/zome.svg' },
  bachs: { name: 'Bachs', tint: '#3B5BDB', glyph: 'bank', logo: '/logos/bachs.svg' },
  kora: { name: 'Kora', tint: '#7048E8', glyph: 'card', logo: '/logos/kora.png' },
  x: { name: 'X', tint: '#1F1F23', glyph: 'post', logo: '/logos/x.svg' },
  linkedin: { name: 'LinkedIn', tint: '#0A66C2', glyph: 'post', logo: '/logos/linkedin.svg' },
  instagram: { name: 'Instagram', tint: '#E1306C', glyph: 'post', logo: '/logos/instagram.svg' },
  analytics: { name: 'Analytics', tint: '#FF6A1F', glyph: 'chart', logo: '/logos/analytics.svg' },
} satisfies Record<string, Connector>

export const CONFIG: Record<Kind, Config> = {
  dome: {
    model: 'openai/gpt-oss-120b', instructions: '', approvals: true, schedule: 'Weekdays at 08:30', dailyLimit: 40,
    connectors: [C.places, C.web, C.email, C.partners],
    skills: [{ name: 'Prospect research', icon: 'search' }, { name: 'Outbound email', icon: 'mail' }, { name: 'Follow-ups', icon: 'clock' }, { name: 'Lead list hygiene', icon: 'check' }],
  },
  bean: {
    model: 'openai/gpt-oss-120b', instructions: '', approvals: true, schedule: 'Every day at 09:00', dailyLimit: 60,
    connectors: [C.partners, C.web, C.email],
    skills: [{ name: 'Verification triage', icon: 'check' }, { name: 'Onboarding nudges', icon: 'mail' }, { name: 'Daily ops brief', icon: 'file' }],
  },
  block: {
    model: 'openai/gpt-oss-120b', instructions: '', approvals: true, schedule: 'Every day at 07:00', dailyLimit: 20,
    connectors: [C.ledger, C.bachs, C.kora],
    skills: [{ name: 'Reconciliation', icon: 'check' }, { name: 'Invoicing', icon: 'file' }, { name: 'Weekly report', icon: 'chart' }],
  },
  clock: {
    model: 'openai/gpt-oss-120b', instructions: '', approvals: true, schedule: 'Every day at 07:00', dailyLimit: 20,
    connectors: [C.email],
    skills: [{ name: 'Meeting prep', icon: 'file' }, { name: 'Reminders', icon: 'clock' }, { name: 'Follow-ups', icon: 'mail' }],
  },
  capsule: {
    model: 'openai/gpt-oss-120b', instructions: '', approvals: true, schedule: 'Mondays at 10:00', dailyLimit: 10,
    connectors: [C.web, C.x, C.linkedin, C.instagram, C.analytics],
    skills: [{ name: 'Post writing', icon: 'file' }, { name: 'Ad monitor', icon: 'chart' }, { name: 'Funnel watch', icon: 'search' }],
  },
}
