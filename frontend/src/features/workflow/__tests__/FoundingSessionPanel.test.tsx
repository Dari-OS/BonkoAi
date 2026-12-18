import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { useBonkoStore } from '@/stores/bonkoStore';
import { FoundingSessionSchema, useFoundingStore } from '@/stores/foundingStore';
import { FoundingPathRail, FoundingSessionPanel } from '../FoundingSessionPanel';

const session = FoundingSessionSchema.parse({
  session_id: 'one', done: false, facts: {}, documents: [], dormant: [],
  nodes: [{ id: 'previous', status: 'answered', title: 'Previous' }],
  current: { node_id: 'activity', title: 'Activity', fact: 'activity', say: 'What?', value_type: 'text', options: [] },
  voice_review: { id: 'r1', value: 'Design' },
});
const sendCommand = vi.fn(async () => {});
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
  vi.useFakeTimers();
  sendCommand.mockClear();
  useFoundingStore.setState({ session, sendCommand });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useFoundingStore.setState({ session: null, sendCommand: null });
  useBonkoStore.getState().reset();
});

it('shows a proposed answer immediately and saves once after five seconds', () => {
  render(<FoundingSessionPanel />);
  expect(screen.getByRole('textbox')).toHaveValue('Design');
  expect(screen.getByText('Saving in 5s')).toBeInTheDocument();
  advance(4999);
  expect(screen.getByText('Saving in 1s')).toBeInTheDocument();
  expect(sendCommand).not.toHaveBeenCalled();
  advance(1);
  advance(5000);
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({ type: 'answer', fact: 'activity', value: 'Design', review_id: 'r1' });
});

it('pauses on edits and saves the corrected text manually', () => {
  render(<FoundingSessionPanel />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'IT' } });
  advance(5500);
  expect(sendCommand).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Save now'));
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({ type: 'answer', fact: 'activity', value: 'IT', review_id: 'r1' });
});

it('shows labels for choices and cancels without saving', () => {
  useFoundingStore.setState({ session: { ...session, current: { ...session.current!, options: [{ id: 'Design', label: 'Graphic design' }] } } });
  render(<FoundingSessionPanel />);
  expect(screen.getByRole('combobox')).toHaveDisplayValue('Graphic design');
  fireEvent.click(screen.getByText('Cancel'));
  advance(6000);
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({ type: 'cancel_review', review_id: 'r1' });
});

it('drops superseded and disconnected timers', () => {
  render(<FoundingSessionPanel />);
  advance(3000);
  act(() => useFoundingStore.setState({ session: { ...session, voice_review: { id: 'r2', value: 'Retail' } } }));
  advance(3000);
  expect(screen.getByRole('textbox')).toHaveValue('Retail');
  act(() => useFoundingStore.setState({ sendCommand: null }));
  advance(3000);
  expect(sendCommand).not.toHaveBeenCalled();
});

it('stops countdown as soon as the founder goes back', () => {
  render(<><FoundingSessionPanel /><FoundingPathRail /></>);
  fireEvent.click(screen.getByText('Return to this step'));
  advance(6000);
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({ type: 'back', node_id: 'previous' });
});

it('renders Protocol v4 confirm approval bar and keeps multi-topic workflow selector', async () => {
  const bonkoSession = FoundingSessionSchema.parse({
    session_id: 'bonko-auto',
    engine: 'bonko',
    graph_id: 'gruendung_einzelunternehmen',
    done: false,
    facts: {},
    active_phase: 1,
    active_step_title: 'Gewerbe anmelden',
    running: false,
    awaiting_auth: false,
    current: {
      node_id: 'phase-1',
      title: 'Gewerbe anmelden',
      say: 'Soll ich diese Daten in das GISA-Formular eintragen?',
      fact: 'response',
      value_type: 'text',
      options: null,
      confirm: true,
      requested_documents: [],
    },
    nodes: [
      { id: 'phase-0', title: 'Preparation & ID Austria', status: 'answered' },
      { id: 'phase-1', title: 'Activity & Trade Licence', status: 'current' },
    ],
    dormant: [],
    documents: [],
  });
  useBonkoStore.setState({
    graphs: [
      {
        id: 'gruendung_einzelunternehmen',
        start: 's0_start',
        title: 'Einzelunternehmen gründen',
        steps: 44,
        creates_company: true,
      },
      {
        id: 'erster_mitarbeiter',
        start: 's0_start',
        title: 'Ersten Mitarbeiter einstellen',
        steps: 20,
        creates_company: false,
      },
    ],
    selectedGraphId: 'gruendung_einzelunternehmen',
  });
  useFoundingStore.setState({ session: bonkoSession, sendCommand });

  render(<FoundingSessionPanel />);
  expect(screen.getByTestId('bonko-confirm-bar')).toBeInTheDocument();
  expect(screen.getByTestId('bonko-workflow-select')).toBeInTheDocument();

  fireEvent.click(screen.getByTestId('bonko-approve-btn'));
  await Promise.resolve();
  expect(sendCommand).toHaveBeenCalledExactlyOnceWith({
    type: 'message',
    text: i18n.t('workflow:advisor.panel.approveMessage'),
    approve: true,
  });
});

it('replaces the checklist offer with a downloadable draft above the facts', async () => {
  const done = { ...session, done: true, voice_review: undefined, facts: { activity: 'Design' } };
  useFoundingStore.setState({ session: done });
  render(<FoundingSessionPanel />);
  await act(async () => { fireEvent.click(screen.getByText('Prepare checklist')); });
  expect(sendCommand).toHaveBeenCalledWith({type: 'documents'});
  const documents = [{ id: 'checklist', title: 'Founding checklist', summary: 'Demo. 1) GISA. 2) SVS.' }];
  act(() => useFoundingStore.setState({ session: { ...done, documents } }));
  expect(screen.queryByText('Prepare checklist')).toBeNull();
  const link = screen.getByRole('link', {name: 'Download checklist'});
  expect(decodeURIComponent(link.getAttribute('href')!)).toContain('1) GISA.\n\n2) SVS.');
  expect(link.compareDocumentPosition(screen.getByText('Collected facts')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('offers free-text chat beside choice buttons and sends a message command', async () => {
  useFoundingStore.setState({
    session: {
      ...session,
      voice_review: undefined,
      current: {
        ...session.current!,
        options: [
          { id: 'full_time', label: 'Full-time' },
          { id: 'side', label: 'On the side' },
        ],
      },
    },
  });
  render(<FoundingSessionPanel />);
  expect(screen.getByTestId('founding-options-with-free-text')).toBeInTheDocument();
  expect(screen.getByText('Full-time')).toBeInTheDocument();
  const freeText = screen.getByTestId('founding-free-text');
  fireEvent.change(freeText, { target: { value: 'Please send the email draft' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  });
  expect(sendCommand).toHaveBeenCalledWith({
    type: 'message',
    text: 'Please send the email draft',
  });
});

it('maps free-text that matches an option label to a graph answer', async () => {
  useFoundingStore.setState({
    session: {
      ...session,
      voice_review: undefined,
      current: {
        ...session.current!,
        fact: 'commitment',
        options: [
          { id: 'full_time', label: 'Full-time' },
          { id: 'side', label: 'On the side' },
        ],
      },
    },
  });
  render(<FoundingSessionPanel />);
  fireEvent.change(screen.getByTestId('founding-free-text'), { target: { value: 'Full-time' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  });
  expect(sendCommand).toHaveBeenCalledWith({
    type: 'answer',
    fact: 'commitment',
    value: 'full_time',
  });
});
