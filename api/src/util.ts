export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function randomToken(bytes = 32): string {
  const a = new Uint8Array(bytes)
  crypto.getRandomValues(a)
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function sixDigits(): string {
  const a = new Uint32Array(1)
  crypto.getRandomValues(a)
  return String(a[0] % 1_000_000).padStart(6, '0')
}

// Lagos is UTC+1 all year.
export const LAGOS_OFFSET_MIN = 60
export function lagos(d: Date) {
  const t = new Date(d.getTime() + LAGOS_OFFSET_MIN * 60_000)
  return { day: t.getUTCDay(), hour: t.getUTCHours(), minute: t.getUTCMinutes(), date: t.toISOString().slice(0, 10) }
}

export const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
