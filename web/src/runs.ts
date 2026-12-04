import type { Kind } from './Bilnion'

// What each agent's screen shows until the backend is live: its model and
// connectors, and one example run, clearly labelled as an example. The
// figures in these runs are illustrations, not data.
export type Step = { icon: 'search' | 'mail' | 'chart' | 'file' | 'check' | 'clock'; text: string; state?: 'done' | 'running' | 'waiting' }
export type Artifact =
  | { type: 'bars'; title: string; unit: string; bars: { label: string; value: number }[] }
  | { type: 'table'; title: string; columns: string[]; rows: string[][] }
export type Run = { ask: string; steps: Step[]; lead: string; points: { label: string; text: string }[]; artifact: Artifact }
export type Setup = { model: string; connectors: string[]; run: Run }

export const SETUP: Record<Kind, Setup> = {
  dome: {
    model: 'Llama 3.3 70B',
    connectors: ['Google Places', 'Email', 'Zome partners'],
    run: {
      ask: 'Find private clinics in Lekki that take HMO patients, and draft a first email to each.',
      steps: [
        { icon: 'search', text: 'Searching Google Places for clinics in Lekki', state: 'done' },
        { icon: 'check', text: 'Leaving out clinics already on Zome', state: 'done' },
        { icon: 'file', text: 'Drafting emails from the clinic playbook', state: 'done' },
        { icon: 'clock', text: 'Waiting for your approval before sending', state: 'waiting' },
      ],
      lead: 'Found 18 clinics and drafted 18 emails.',
      points: [
        { label: 'Who', text: '18 private clinics in Lekki with a public email, none of them on Zome yet.' },
        { label: 'What I wrote', text: 'A short note on getting HMO claims paid faster, signed by Bops, with one link to partners.myzome.app.' },
        { label: 'Next', text: 'The drafts are waiting for you. Nothing is sent until you approve it.' },
      ],
      artifact: { type: 'table', title: 'Clinics found', columns: ['Clinic', 'Area', 'Status'], rows: [['Example Clinic A', 'Lekki Phase 1', 'Draft ready'], ['Example Clinic B', 'Ikate', 'Draft ready'], ['Example Clinic C', 'Chevron', 'Draft ready']] },
    },
  },
  bean: {
    model: 'Llama 3.3 70B',
    connectors: ['Zome partners', 'Email'],
    run: {
      ask: 'Which businesses are stuck in verification, and why?',
      steps: [
        { icon: 'search', text: 'Reading every business still in review', state: 'done' },
        { icon: 'chart', text: 'Grouping them by the step they stopped at', state: 'done' },
        { icon: 'mail', text: 'Drafting a reminder for each owner', state: 'done' },
      ],
      lead: 'Most of them are stuck on one document.',
      points: [
        { label: 'Where', text: 'The operating licence upload is where most businesses stop.' },
        { label: 'Why', text: 'Several uploaded a photo of the licence instead of a scan, and it came back unreadable.' },
        { label: 'What I did', text: 'Drafted a friendly reminder to each owner with a tip on scanning the licence. Ready for your approval.' },
      ],
      artifact: { type: 'bars', title: 'Where businesses stop, this week', unit: 'businesses', bars: [{ label: 'Your ID', value: 2 }, { label: 'CAC', value: 3 }, { label: 'Licence', value: 7 }, { label: 'Address', value: 1 }] },
    },
  },
  block: {
    model: 'Llama 3.3 70B',
    connectors: ['Zome ledger', 'Bachs', 'Kora'],
    run: {
      ask: 'Reconcile last week’s payouts against Bachs and Kora.',
      steps: [
        { icon: 'search', text: 'Reading last week’s payouts from the ledger', state: 'done' },
        { icon: 'check', text: 'Matching each one to a Bachs or Kora record', state: 'done' },
        { icon: 'file', text: 'Writing up what does not match', state: 'done' },
      ],
      lead: 'Everything matched except two payouts.',
      points: [
        { label: 'Matched', text: 'Every other payout has a matching provider record with the same amount and date.' },
        { label: 'Open', text: 'Two payouts are marked sent in the ledger but have no Kora record yet.' },
        { label: 'What I did', text: 'Listed both with their transaction IDs for the finance team to check.' },
      ],
      artifact: { type: 'bars', title: 'Payouts matched, by day', unit: 'payouts', bars: [{ label: 'Mon', value: 9 }, { label: 'Tue', value: 12 }, { label: 'Wed', value: 8 }, { label: 'Thu', value: 14 }, { label: 'Fri', value: 11 }] },
    },
  },
  capsule: {
    model: 'Llama 3.3 70B',
    connectors: ['X', 'LinkedIn', 'Instagram'],
    run: {
      ask: 'Write this week’s posts about saving for care.',
      steps: [
        { icon: 'search', text: 'Reading last week’s posts and how they did', state: 'done' },
        { icon: 'file', text: 'Writing three posts in the Zome voice', state: 'done' },
        { icon: 'clock', text: 'Waiting for your approval before posting', state: 'waiting' },
      ],
      lead: 'Three posts are ready, one for each channel.',
      points: [
        { label: 'X', text: 'A short thread on what a Care Purse is for.' },
        { label: 'LinkedIn', text: 'The founder story: why clinics close and how Zome helps.' },
        { label: 'Instagram', text: 'A carousel on adding Zome to your home screen.' },
      ],
      artifact: { type: 'table', title: 'This week’s posts', columns: ['Channel', 'Topic', 'Status'], rows: [['X', 'What a Care Purse is for', 'Needs approval'], ['LinkedIn', 'Why clinics close', 'Needs approval'], ['Instagram', 'Home screen', 'Needs approval']] },
    },
  },
}

// What is waiting on the person, per agent: shown as a badge in the header and
// the sidebar, and as a bar on the agent's screen. Example data until the
// backend reports real approvals.
export const ATTENTION: Record<Kind, { count: number; items: string[] }> = {
  dome: { count: 18, items: ['18 emails are waiting for your approval'] },
  bean: { count: 0, items: [] },
  block: { count: 0, items: [] },
  capsule: { count: 3, items: ['3 posts are waiting for your approval'] },
}
