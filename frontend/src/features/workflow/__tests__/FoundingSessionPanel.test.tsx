import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
