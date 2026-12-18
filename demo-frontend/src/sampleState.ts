import type { SessionState } from './types'

/**
 * Pitch fixture. Shows the active founding path, a faded Kleinunternehmer
 * branch left behind at the revenue question, the facts collected so far,
 * and a draft checklist. No LiveKit connection required.
 */
export const sampleState: SessionState = {
  session_id: 'sample',
  done: false,
  facts: {
    activity: 'web design',
    commitment: 'full_time',
    annual_revenue_eur: 80000,
  },
  current: {
    node_id: 'ask_name',
    kind: 'question',
    title: 'Your name',
    say: 'Ask for the full name the business will be registered under.',
    fact: 'full_name',
    value_type: 'text',
    options: null,
    previous_value: null,
    help: 'Used on the draft checklist.',
    sources: [],
  },
  nodes: [
    {
      id: 'ask_activity',
      title: 'What you will do',
      kind: 'question',
      status: 'answered',
      parent_id: null,
      fact: 'activity',
      value: 'web design',
    },
    {
      id: 'route_trade:free',
      title: 'Free trade',
      kind: 'decision',
      status: 'answered',
      parent_id: 'ask_activity',
      fact: null,
      value: null,
    },
    {
      id: 'ask_commitment',
      title: 'Full-time or on the side',
      kind: 'question',
      status: 'answered',
      parent_id: 'route_trade:free',
      fact: 'commitment',
      value: 'full_time',
    },
    {
      id: 'ask_revenue',
      title: 'Expected revenue',
      kind: 'question',
      status: 'answered',
      parent_id: 'ask_commitment',
      fact: 'annual_revenue_eur',
      value: 80000,
    },
    {
      id: 'route_vat:regular',
      title: 'Regular VAT',
      kind: 'decision',
      status: 'answered',
      parent_id: 'ask_revenue',
      fact: null,
      value: null,
    },
    {
      id: 'explain_regular',
      title: 'VAT registration',
      kind: 'info',
      status: 'answered',
      parent_id: 'route_vat:regular',
      fact: null,
      value: null,
    },
    {
      id: 'ask_name',
      title: 'Your name',
      kind: 'question',
      status: 'current',
      parent_id: 'explain_regular',
      fact: 'full_name',
      value: null,
    },
  ],
  dormant: [
    {
      id: 'route_vat:klein',
      title: 'Small business (Kleinunternehmer)',
      kind: 'decision',
      status: 'dormant',
      parent_id: 'ask_revenue',
      fact: null,
      value: null,
    },
    {
      id: 'ask_vat_option',
      title: 'Stay exempt or charge VAT',
      kind: 'question',
      status: 'dormant',
      parent_id: 'route_vat:klein',
      fact: 'vat_option',
      value: 'stay_exempt',
    },
  ],
  documents: [
    {
      id: 'checklist',
      title: 'Founding checklist',
      summary:
        'Web design, full-time, expected revenue EUR 80,000. Register the free trade in GISA, file NeuFöG so the founding fees are waived, submit Verf24 in FinanzOnline for a tax number, apply for a UID and plan on VAT returns, and register with SVS. Draft only. The founder files these personally.',
      url: null,
    },
  ],
}
