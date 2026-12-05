// Emails in Zome's brand: the same palette, type and layout as the emails Zome
// itself sends (zome/backend/internal/auth/mailbrand and internal/mail). Kept
// light on purpose: a first email to a clinic should read like a person wrote
// it, with the Zome mark at the top and a clean signature, not a newsletter.
// Every email also goes out as plain text, for mail apps that show only that.

const INK = '#4E3533' // cocoa
const INK2 = '#76615F'
const INK3 = '#8A7775' // small print: 4.2:1 on white
const RULE = '#ECE6DC'
const PAPER = '#FFFFFF'
const TEXT = "'Instrument Sans','Helvetica Neue',Helvetica,-apple-system,'Segoe UI',Arial,sans-serif"
// the rings, pink on white, drawn at three times the size shown (22 by 37)
const MARK_PATH = '/mail/zome-mark.png'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// one paragraph of the email: line breaks kept, web and email addresses linked
function para(text: string): string {
  return esc(text)
    .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)])/g, `<a href="$1" style="color:${INK};text-decoration:underline;">$1</a>`)
    .replace(/(^|[\s(])([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi, `$1<a href="mailto:$2" style="color:${INK};text-decoration:underline;">$2</a>`)
    .replace(/\n/g, '<br>')
}

// The sign-off is the last short block ("Bops\nZome"): shown as a signature.
function split(body: string): { paras: string[]; sig: string[] | null } {
  const paras = body.trim().split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)
  const last = paras[paras.length - 1] ?? ''
  const lines = last.split('\n').map((l) => l.trim()).filter(Boolean)
  const CLOSING = /^(best|best regards|thanks|thank you|many thanks|regards|kind regards|warm regards|warmly|cheers|sincerely)[,!.]?$/i
  // "Best regards,\nLedger": the closing line stays with the text, the name block is the signature
  if (paras.length > 1 && lines.length >= 2 && lines.length <= 5 && CLOSING.test(lines[0]) && lines.slice(1).every((l) => l.length <= 60))
    return { paras: [...paras.slice(0, -1), lines[0]], sig: lines.slice(1) }
  // "Bops\nZome": a short name block on its own
  if (paras.length > 1 && lines.length <= 4 && lines.every((l) => l.length <= 60) && !/[.?!,]$/.test(lines[0] ?? '') && !CLOSING.test(lines[0] ?? ''))
    return { paras: paras.slice(0, -1), sig: lines }
  return { paras, sig: null }
}

export type FooterLink = { label: string; url: string }

// The website and the social pages, from the Worker's settings (wrangler.toml [vars]).
export function footerLinks(env: { WEBSITE_URL?: string; SOCIAL_LINKEDIN?: string; SOCIAL_X?: string; SOCIAL_INSTAGRAM?: string; SOCIAL_FACEBOOK?: string }): FooterLink[] {
  const site = env.WEBSITE_URL || 'https://usezome.com'
  return [
    { label: site.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''), url: site },
    { label: 'LinkedIn', url: env.SOCIAL_LINKEDIN ?? '' },
    { label: 'X', url: env.SOCIAL_X ?? '' },
    { label: 'Instagram', url: env.SOCIAL_INSTAGRAM ?? '' },
    { label: 'Facebook', url: env.SOCIAL_FACEBOOK ?? '' },
  ].filter((l) => /^https:\/\//.test(l.url))
}

// The same links for the plain-text copy of an email.
export const footerText = (links: FooterLink[]) => `Zome${links.map((l, i) => (i === 0 ? ` · ${l.label}` : ` · ${l.label}: ${l.url}`)).join('')}`

export function brandedHtml(o: { subject: string; body: string; footer?: string; appUrl: string; links?: FooterLink[] }): string {
  const { paras, sig } = split(o.body)
  const pre = paras[0]?.replace(/\s+/g, ' ').slice(0, 120) ?? ''
  const rows = paras.map((p, i) =>
    `<tr><td align="left" style="padding-top:${i === 0 ? 32 : 16}px;"><p style="margin:0;font-family:${TEXT};font-size:16px;line-height:1.6;color:${INK};">${para(p)}</p></td></tr>`).join('\n')
  const signature = sig ? `<tr><td align="left" style="padding-top:28px;">
    <p style="margin:0;font-family:${TEXT};font-size:16px;line-height:1.4;font-weight:600;color:${INK};">${esc(sig[0])}</p>
    ${sig.slice(1).map((l) => `<p style="margin:2px 0 0;font-family:${TEXT};font-size:13px;line-height:1.45;color:${INK2};">${para(l)}</p>`).join('')}
  </td></tr>` : ''
  const links = o.links?.length ? o.links : [{ label: 'usezome.com', url: 'https://usezome.com' }]
  const linkRow = `Zome · ${links.map((l) => `<a href="${esc(l.url)}" style="color:${INK3};text-decoration:underline;">${esc(l.label)}</a>`).join(' · ')}`
  const foot = [o.footer ? esc(o.footer) : '', linkRow].filter(Boolean).join('<br>')
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(o.subject)}</title>
</head>
<body style="margin:0;padding:0;background:${PAPER};color-scheme:light;">
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;">${esc(pre)}</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:${PAPER};">
  <tr>
    <td align="center" style="padding:36px 22px 40px;">
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:520px;">
        <tr><td align="left" style="padding-bottom:20px;border-bottom:1px solid ${RULE};">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
            <td valign="middle"><img src="${o.appUrl}${MARK_PATH}" width="22" height="37" alt="Zome" style="display:block;width:22px;height:37px;border:0;outline:none;text-decoration:none;"></td>
            <td valign="middle" style="padding-left:10px;font-family:${TEXT};font-size:21px;line-height:1;font-weight:600;letter-spacing:-.02em;color:${INK};">Zome</td>
          </tr></table>
        </td></tr>
${rows}
${signature}
        <tr><td style="padding-top:36px;"><div style="height:1px;line-height:1px;font-size:0;background:${RULE};">&nbsp;</div></td></tr>
        <tr><td align="left" style="padding-top:16px;">
          <p style="margin:0;font-family:${TEXT};font-size:12px;line-height:1.7;color:${INK3};">${foot}</p>
        </td></tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`
}
