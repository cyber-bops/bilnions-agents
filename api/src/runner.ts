import type { Deps } from './env'
import { chat, type Msg } from './groq'
import { TOOLS, NOT_CONNECTED, type Ctx } from './tools'
import { decide } from './approvals'

// One run: the agent reads the ask, calls tools in turns (each call is a step
// the person can see), and finishes with an answer. Emails and posts it drafts
// wait for approval, and the run then shows as waiting.

const MAX_TURNS = 8

type AgentRow = { kind: string; name: string; role: string; about: string; model: string; instructions: string; daily_limit: number; approvals: boolean }

function system(a: AgentRow, skills: { name: string; instructions: string }[]) {
  return [
    `You are ${a.name}, Zome's ${a.role.toLowerCase()} agent. ${a.about}`,
    'Zome (myzome.app) helps Nigerian families save for health care with a Care Purse, and helps clinics take payments and get HMO claims paid (partners.myzome.app).',
    'Work step by step with your tools. Never invent facts, figures, contacts or email addresses: only use what a tool gave you.',
    'Nothing you draft is sent until the person approves it. Write emails short, warm and specific, in plain English, signed "Bops, Zome".',
    'Finish with a short answer: one line saying what you found or did, then a few lines starting with a bold label like **Who:**, **What I did:** or **Next:**.',
    NOT_CONNECTED[a.kind] ?? '',
    a.instructions ? `The person's standing instructions: ${a.instructions}` : '',
    ...skills.map((s) => `Skill "${s.name}": ${s.instructions}`),
  ].filter(Boolean).join('\n')
}

export async function startRun(d: Deps, ws: string, kind: string, ask: string, trigger: 'ask' | 'schedule'): Promise<number> {
  const [a] = await d.sql<AgentRow>(`select kind, name, role, about, model, instructions, daily_limit, approvals from agents where workspace_id = $1 and kind = $2`, [ws, kind])
  if (!a) throw new Error('No such agent')
  const [r] = await d.sql<{ id: number }>(`insert into runs (workspace_id, kind, trigger, ask, model, started_at) values ($1, $2, $3, $4, $5, $6) returning id`, [ws, kind, trigger, ask, a.model, d.now()])
  return Number(r.id)
}

export async function execute(d: Deps, ws: string, runId: number): Promise<void> {
  const [run] = await d.sql<{ kind: string; ask: string }>(`select kind, ask from runs where id = $1`, [runId])
  const [a] = await d.sql<AgentRow>(`select kind, name, role, about, model, instructions, daily_limit, approvals from agents where workspace_id = $1 and kind = $2`, [ws, run.kind])
  const skills = await d.sql<{ name: string; instructions: string }>(`select name, instructions from skills where workspace_id = $1 and (kind is null or kind = $2) and instructions <> ''`, [ws, a.kind])
  const tools = TOOLS[a.kind] ?? []
  const ctx: Ctx = { d, ws, kind: a.kind, runId, dailyLimit: a.daily_limit, approvalsMade: 0 }
  const msgs: Msg[] = [{ role: 'system', content: system(a, skills) }, { role: 'user', content: run.ask }]
  const step = (icon: string, text: string, state = 'done') => d.sql(`insert into steps (run_id, icon, text, state) values ($1, $2, $3, $4)`, [runId, icon, text, state])
  let tin = 0, tout = 0
  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const rep = await chat(d, a.model, msgs, tools.map((t) => t.spec))
      tin += rep.usage.prompt_tokens; tout += rep.usage.completion_tokens
      const calls = rep.message.tool_calls ?? []
      msgs.push({ role: 'assistant', content: rep.message.content ?? null, tool_calls: calls.length ? calls : undefined })
      if (!calls.length) {
        const waiting = ctx.approvalsMade > 0
        if (waiting) await step('clock', `Waiting for your approval (${ctx.approvalsMade} ${ctx.approvalsMade === 1 ? 'item' : 'items'})`, 'waiting')
        await d.sql(`update runs set status = $2, answer = $3, tokens_in = $4, tokens_out = $5, finished_at = $6 where id = $1`,
          [runId, waiting ? 'waiting' : 'done', rep.message.content ?? '', tin, tout, d.now()])
        // approvals switched off: the agent's drafts go out as soon as it finishes
        if (waiting && !a.approvals) {
          const ids = await d.sql<{ id: number }>(`select id from approvals where run_id = $1 and status = 'pending'`, [runId])
          for (const x of ids) await decide(d, ws, Number(x.id), null, true)
        }
        return
      }
      for (const call of calls) {
        const tool = tools.find((t) => t.spec.function.name === call.function.name)
        let args: any = {}
        try { args = JSON.parse(call.function.arguments || '{}') } catch { /* the model sent bad JSON */ }
        let out: string
        if (!tool) out = `There is no tool called ${call.function.name}.`
        else {
          await step(tool.icon, tool.step(args))
          try { out = await tool.run(ctx, args) } catch (e) { out = `The tool failed: ${(e as Error).message}` }
        }
        msgs.push({ role: 'tool', tool_call_id: call.id, content: out.slice(0, 8000) })
      }
    }
    throw new Error(`Stopped after ${MAX_TURNS} turns without an answer`)
  } catch (e) {
    await step('x', (e as Error).message, 'failed')
    await d.sql(`update runs set status = 'failed', error = $2, tokens_in = $3, tokens_out = $4, finished_at = $5 where id = $1`, [runId, (e as Error).message, tin, tout, d.now()])
  }
}
