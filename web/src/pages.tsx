import { useState } from 'react'
import { Bilnion, BILNIONS, type Kind } from './Bilnion'
import { ATTENTION } from './runs'
import { CONFIG } from './config'
import { Icon } from './icons'
import { Dot } from './AgentScreen'

// Every page but an agent's workspace. Nothing is connected yet, so pages show
// their empty states; Schedules, Skills and Connectors read each agent's real
// setup; the Inbox shows the example approvals the attention badges count.

const agent = (k: Kind) => BILNIONS.find((b) => b.kind === k)!
const slug = (k: Kind) => agent(k).name.toLowerCase()

export function Page({ title, desc, actions, children }: { title: string; desc?: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="page">
      <header className="page-head">
        <div><h1>{title}</h1>{desc && <p className="about">{desc}</p>}</div>
        {actions && <div className="page-actions">{actions}</div>}
      </header>
      {children}
    </div>
  )
}

export function Empty({ icon, title, text, action }: { icon: string; title: string; text: string; action?: React.ReactNode }) {
  return (
    <div className="blank">
      <span className="blank-ic"><Icon name={icon} /></span>
      <p className="blank-title">{title}</p>
      <p className="blank-text">{text}</p>
      {action}
    </div>
  )
}

const btn = (label: string, icon?: string, primary = false) => (
  <button className={`btn${primary ? ' primary' : ''}`}>{icon && <Icon name={icon} />}{label}</button>
)

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export function Home() {
  const waiting = BILNIONS.filter((b) => ATTENTION[b.kind].count > 0)
  const total = waiting.reduce((n, b) => n + ATTENTION[b.kind].count, 0)
  return (
    <Page title={greeting()} desc="Here is what your agents are up to today.">
      <div className="stats">
        <div className="stat"><span>Waiting for you</span><b>{total}</b><small>Example approvals</small></div>
        <div className="stat"><span>Runs today</span><b>0</b><small>None yet</small></div>
        <div className="stat"><span>Emails sent</span><b>0</b><small>This week</small></div>
        <div className="stat"><span>Replies</span><b>0</b><small>This week</small></div>
      </div>

      <section className="sec">
        <div className="block-head"><h2>Needs you</h2><a href="#/inbox" className="link">Open inbox<Icon name="arrow" /></a></div>
        <ul className="list">
          {waiting.map((b) => (
            <li key={b.kind}>
              <Bilnion agent={b} size={28} mood="surprised" look={{ x: 0, y: 0 }} />
              <div className="grow"><b>{ATTENTION[b.kind].items[0]}</b><span className="mute">{b.name} · {b.role}</span></div>
              <a className="btn" href={`#/agent/${slug(b.kind)}`}>Review</a>
            </li>
          ))}
        </ul>
      </section>

      <section className="sec">
        <div className="block-head"><h2>Your agents</h2></div>
        <div className="agents">
          {BILNIONS.map((b) => (
            <a key={b.kind} className="agent-card" href={`#/agent/${slug(b.kind)}`}>
              <Bilnion agent={b} size={36} mood="calm" />
              <b>{b.name}</b>
              <span className="mute">{b.role}</span>
              <span className="state"><i />Idle · {CONFIG[b.kind].schedule}</span>
            </a>
          ))}
        </div>
      </section>
    </Page>
  )
}

export function Inbox() {
  const [done, setDone] = useState<Record<string, 'approved' | 'declined'>>({})
  const rows = [
    ...Array.from({ length: 4 }, (_, i) => ({ id: `s${i}`, kind: 'dome' as Kind, title: `First email to Example Clinic ${'ABCD'[i]}`, detail: 'Lekki · drafted from the clinic playbook' })),
    ...['What a Care Purse is for', 'Why clinics close', 'Zome on your home screen'].map((t, i) => ({ id: `b${i}`, kind: 'capsule' as Kind, title: t, detail: ['X thread', 'LinkedIn post', 'Instagram carousel'][i] })),
  ]
  return (
    <Page title="Inbox" desc="Everything the agents want you to approve, in one place." actions={<>{btn('Approve all', 'check')}</>}>
      <p className="example"><Icon name="info" />Example approvals. Real ones arrive here once the agents are connected.</p>
      <ul className="list inbox">
        {rows.map((r) => (
          <li key={r.id} className={done[r.id] ? 'settled' : ''}>
            <Bilnion agent={agent(r.kind)} size={26} mood="calm" look={{ x: 0, y: 0 }} />
            <div className="grow"><b>{r.title}</b><span className="mute">{agent(r.kind).name} · {r.detail}</span></div>
            {done[r.id] ? <span className={`tag ${done[r.id]}`}>{done[r.id] === 'approved' ? 'Approved' : 'Declined'}</span> : (
              <div className="row-actions">
                <button className="btn ghost" onClick={() => setDone((d) => ({ ...d, [r.id]: 'declined' }))}>Decline</button>
                <button className="btn primary" onClick={() => setDone((d) => ({ ...d, [r.id]: 'approved' }))}>Approve</button>
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="note">Showing 7 of {BILNIONS.reduce((n, b) => n + ATTENTION[b.kind].count, 0)}.</p>
    </Page>
  )
}

export function Mail() {
  const boxes = [{ addr: 'bops@usezome.com', note: 'Outreach' }, { addr: 'hello@usezome.com', note: 'Alias' }]
  const [box, setBox] = useState(0)
  return (
    <div className="mail">
      <aside className="mail-boxes">
        <button className="btn primary wide"><Icon name="plus" />Compose</button>
        <p className="group-name">Mailboxes</p>
        {boxes.map((b, i) => (
          <button key={b.addr} className={`item${box === i ? ' on' : ''}`} onClick={() => setBox(i)}><Icon name="mail" /><span className="grow">{b.addr}</span><span className="mute small">{b.note}</span></button>
        ))}
        <button className="item add"><Icon name="plus" />Add a mailbox</button>
      </aside>
      <section className="mail-list">
        <div className="mail-tabs"><button className="on">Inbox</button><button>Sent</button><button>Drafts</button></div>
        <Empty icon="inbox" title="No mail yet" text={`Mail to ${boxes[box].addr} shows up here once the mailbox is connected. Agents read replies and file them to the right contact.`} action={<button className="btn">Connect mailbox</button>} />
      </section>
    </div>
  )
}

export function Briefings() {
  return (
    <Page title="Briefings" desc="A short note every morning, and a report every Monday, written from what the agents did.">
      <div className="split">
        <section className="card"><header><h2>Daily briefing</h2><span className="mute">Weekdays · 07:30</span></header>
          <Empty icon="sun" title="Your first briefing is on its way" text="Once the agents have run, you get a summary here and by email: what happened, what needs you, what is next." />
        </section>
        <section className="card"><header><h2>Weekly report</h2><span className="mute">Mondays · 08:00</span></header>
          <Empty icon="file" title="No reports yet" text="Each Monday: outreach, replies, onboarding, money in and out, and AI spend, compared with the week before." />
        </section>
      </div>
    </Page>
  )
}

export function Runs() {
  return (
    <Page title="Runs" desc="Every task an agent has done, with each step it took." actions={btn('Filter', 'search')}>
      <div className="table-card">
        <table className="table"><thead><tr><th>Agent</th><th>Task</th><th>Status</th><th>Started</th><th>Duration</th><th className="r">Tokens</th></tr></thead></table>
        <Empty icon="runs" title="No runs yet" text="When an agent works, on a schedule or when you ask, the run is listed here and you can open it to see every step." />
      </div>
    </Page>
  )
}

export function Schedules() {
  const [on, setOn] = useState<Record<Kind, boolean>>({ dome: true, bean: true, block: true, capsule: true })
  return (
    <Page title="Schedules" desc="When each agent works on its own. Agents only start once they are connected.">
      <div className="table-card">
        <table className="table">
          <thead><tr><th>Agent</th><th>Runs</th><th>Daily limit</th><th>Approvals</th><th className="r">On</th></tr></thead>
          <tbody>
            {BILNIONS.map((b) => (
              <tr key={b.kind}>
                <td><span className="cell-agent"><Bilnion agent={b} size={22} mood="calm" look={{ x: 0, y: 0 }} /><b>{b.name}</b><span className="mute">{b.role}</span></span></td>
                <td>{CONFIG[b.kind].schedule}</td>
                <td className="num">{CONFIG[b.kind].dailyLimit} actions</td>
                <td>{CONFIG[b.kind].approvals ? 'Ask first' : 'Automatic'}</td>
                <td className="r"><input type="checkbox" className="switch" aria-label={`${b.name} schedule on`} checked={on[b.kind]} onChange={(e) => setOn((o) => ({ ...o, [b.kind]: e.target.checked }))} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Page>
  )
}

export function Contacts() {
  return (
    <Page title="Contacts" desc="The clinics, businesses and people the agents reach out to, and where each one stands." actions={<>{btn('Import CSV', 'file')}{btn('Add contact', 'plus', true)}</>}>
      <div className="filters">{['All', 'New', 'Contacted', 'Replied', 'Signed up', 'Not interested'].map((f, i) => <button key={f} className={`chip-f${i === 0 ? ' on' : ''}`}>{f}</button>)}</div>
      <div className="table-card">
        <table className="table"><thead><tr><th>Name</th><th>Business</th><th>Area</th><th>Stage</th><th>Last touch</th><th>Owner</th></tr></thead></table>
        <Empty icon="users" title="No contacts yet" text="Scout adds the clinics and businesses it finds; you can import a list too. Anyone who asks not to be contacted stays on the do-not-contact list." />
      </div>
    </Page>
  )
}

export function Skills() {
  return (
    <Page title="Skills" desc="What each agent knows how to do. Write your own and give it to any agent." actions={btn('New skill', 'plus', true)}>
      <div className="grid3">
        {BILNIONS.flatMap((b) => CONFIG[b.kind].skills.map((s) => (
          <div key={b.kind + s.name} className="tile">
            <span className="tile-ic"><Icon name={s.icon} /></span>
            <b>{s.name}</b>
            <span className="used"><Bilnion agent={b} size={16} mood="calm" look={{ x: 0, y: 0 }} />{b.name}</span>
          </div>
        )))}
      </div>
    </Page>
  )
}

export function Connectors() {
  const all = new Map<string, { c: (typeof CONFIG)['dome']['connectors'][number]; by: Kind[] }>()
  BILNIONS.forEach((b) => CONFIG[b.kind].connectors.forEach((c) => { const e = all.get(c.name) ?? { c, by: [] }; e.by.push(b.kind); all.set(c.name, e) }))
  return (
    <Page title="Connectors" desc="The apps and accounts the agents work with. Keys are stored encrypted and never shown again.">
      <div className="grid3">
        {[...all.values()].map(({ c, by }) => (
          <div key={c.name} className="tile conn">
            <div className="tile-top"><Dot c={c} size={36} /><span className="tag off">Not connected</span></div>
            <b>{c.name}</b>
            <span className="used">{by.map((k) => <Bilnion key={k} agent={agent(k)} size={16} mood="calm" look={{ x: 0, y: 0 }} />)}Used by {by.map((k) => agent(k).name).join(', ')}</span>
            <button className="btn wide">Connect</button>
          </div>
        ))}
      </div>
    </Page>
  )
}

export function Settings() {
  const [tab, setTab] = useState('Workspace')
  return (
    <Page title="Settings">
      <div className="seg">{['Workspace', 'Team', 'Plan', 'API keys'].map((t) => <button key={t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</div>
      {tab === 'Workspace' && (
        <div className="form">
          <label className="field"><b>Workspace name</b><input defaultValue="Zome" /></label>
          <label className="field"><b>Sending domain</b><input defaultValue="usezome.com" /><small className="mute">SPF, DKIM and DMARC pass.</small></label>
          <label className="field"><b>Time zone</b><select defaultValue="Africa/Lagos"><option>Africa/Lagos</option></select></label>
          <div><button className="btn primary">Save</button></div>
        </div>
      )}
      {tab === 'Team' && <Empty icon="users" title="Just you for now" text="Invite people to review approvals, read briefings or manage agents." action={<button className="btn primary">Invite someone</button>} />}
      {tab === 'Plan' && <Empty icon="bolt" title="Free while Zome uses it" text="Zome Agents runs on free tiers today: Cloudflare for hosting, Neon for the database and Groq for the models. Paid plans come when it opens to other businesses." />}
      {tab === 'API keys' && <Empty icon="plug" title="No keys added" text="Add your Groq key to let the agents think, and a Google Places key so Scout can search. Keys are encrypted and never shown again." action={<button className="btn primary">Add a key</button>} />}
    </Page>
  )
}
