import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ExpenseCategory } from '../../types';

const {
  hasSupabaseSession,
  getGmailConnections,
  getPendingGmailCaptures,
  syncGmail,
  confirmGmailCapture,
  dismissGmailCapture,
} = vi.hoisted(() => ({
  hasSupabaseSession: vi.fn(),
  getGmailConnections: vi.fn(),
  getPendingGmailCaptures: vi.fn(),
  syncGmail: vi.fn(),
  confirmGmailCapture: vi.fn(),
  dismissGmailCapture: vi.fn(),
}));

vi.mock('../../services/householdGmail', async () => {
  const actual = await vi.importActual<typeof import('../../services/householdGmail')>(
    '../../services/householdGmail',
  );
  return {
    ...actual,
    hasSupabaseSession,
    getGmailConnections,
    getPendingGmailCaptures,
    syncGmail,
    confirmGmailCapture,
    dismissGmailCapture,
  };
});

import { HouseholdGmailInbox } from '../../components/HouseholdGmailInbox';

const makeCapture = (overrides: Record<string, unknown> = {}) => ({
  id: 'cap-1',
  owner: 'partner' as const,
  dedup_key: 'gmail:partner:m1#0',
  message_id: 'm1',
  kind: 'clean' as const,
  counterparty: 'REWE Markt',
  amount: 42.8,
  raw_line: 'REWE Markt: -42,80 EUR',
  reason: null,
  posted_at: '2026-12-01T10:00:00Z',
  ...overrides,
});

const partnerConn = {
  owner: 'partner' as const,
  email: 'partner@gmail.com',
  last_polled_at: '2026-12-01T10:05:00Z',
  last_capture_at: '2026-12-01T10:00:00Z',
  last_suspicious_at: null,
  last_poll_failed_at: null,
};

const meConn = {
  owner: 'me' as const,
  email: 'me@gmail.com',
  last_polled_at: '2026-12-01T10:05:00Z',
  last_capture_at: '2026-12-01T10:00:00Z',
  last_suspicious_at: null,
  last_poll_failed_at: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  hasSupabaseSession.mockResolvedValue(true);
  getGmailConnections.mockResolvedValue({ configured: true, connections: [] });
  getPendingGmailCaptures.mockResolvedValue([]);
  syncGmail.mockResolvedValue({
    synced: 2,
    new_captures: 1,
    failed_owners: [],
    connections: [meConn, partnerConn],
  });
  dismissGmailCapture.mockResolvedValue({ capture_id: 'cap-1', status: 'dismissed' });
});

describe('HouseholdGmailInbox', () => {
  it('renders nothing when unauthenticated or when no connections and no pending items exist', async () => {
    hasSupabaseSession.mockResolvedValueOnce(false);
    const { container: guestContainer } = render(
      <HouseholdGmailInbox onAddExpense={vi.fn()} />,
    );
    await waitFor(() => expect(hasSupabaseSession).toHaveBeenCalled());
    expect(guestContainer).toBeEmptyDOMElement();
    expect(getGmailConnections).not.toHaveBeenCalled();

    const { container: emptyContainer } = render(
      <HouseholdGmailInbox onAddExpense={vi.fn()} />,
    );
    await waitFor(() => expect(getGmailConnections).toHaveBeenCalled());
    expect(emptyContainer).toBeEmptyDOMElement();
  });

  it('displays Me and Partner captures with owner pills and health warnings', async () => {
    getGmailConnections.mockResolvedValue({
      configured: true,
      connections: [
        { ...meConn, last_poll_failed_at: '2026-12-01T10:10:00Z' },
        {
          ...partnerConn,
          last_suspicious_at: '2026-12-01T10:00:00Z',
          last_capture_at: '2026-12-01T10:00:00Z',
        },
      ],
    });
    getPendingGmailCaptures.mockResolvedValue([
      makeCapture({ id: 'cap-me', owner: 'me', counterparty: 'EDEKA', amount: 18.5 }),
      makeCapture({ id: 'cap-p', owner: 'partner', counterparty: 'dm-drogerie', amount: 14.2 }),
    ]);

    render(<HouseholdGmailInbox onAddExpense={vi.fn()} />);

    expect(await screen.findByText('Household Gmail (Sparkasse)')).toBeInTheDocument();
    expect(screen.getByText('me@gmail.com')).toBeInTheDocument();
    expect(screen.getByText('partner@gmail.com')).toBeInTheDocument();
    expect(screen.getByText('Sync failed')).toBeInTheDocument();
    expect(screen.getByText('Check wording')).toBeInTheDocument();
    expect(screen.getByText('EDEKA')).toBeInTheDocument();
    expect(screen.getByText('dm-drogerie')).toBeInTheDocument();
  });

  it('syncs on demand and refreshes pending captures', async () => {
    const user = userEvent.setup();
    getGmailConnections.mockResolvedValue({ configured: true, connections: [meConn] });
    getPendingGmailCaptures
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([makeCapture({ id: 'cap-new', counterparty: 'ALDI', amount: 25 })]);

    render(<HouseholdGmailInbox onAddExpense={vi.fn()} />);

    await screen.findByText('Household Gmail (Sparkasse)');
    await user.click(screen.getByRole('button', { name: /sync now/i }));

    expect(syncGmail).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('ALDI')).toBeInTheDocument();
  });

  it('confirms a partner capture and forwards the partner expense to onAddExpense', async () => {
    const user = userEvent.setup();
    const onAddExpense = vi.fn().mockResolvedValue(undefined);
    const confirmedExpense = {
      id: 'exp-99',
      name: 'REWE Markt',
      amount: 42.8,
      category: ExpenseCategory.FOOD,
      vendor: 'REWE Markt',
      isRecurring: false,
      date: '2026-12-01',
      owner: 'partner' as const,
    };

    getGmailConnections.mockResolvedValue({ configured: true, connections: [partnerConn] });
    getPendingGmailCaptures.mockResolvedValue([makeCapture()]);
    confirmGmailCapture.mockResolvedValue({
      capture_id: 'cap-1',
      expense: confirmedExpense,
    });

    render(<HouseholdGmailInbox onAddExpense={onAddExpense} />);

    await user.click(await screen.findByRole('button', { name: /REWE Markt/i }));
    const dialog = screen.getByRole('dialog', { name: /review gmail capture/i });
    await user.selectOptions(within(dialog).getByLabelText('Category'), ExpenseCategory.FOOD);
    await user.click(within(dialog).getByRole('button', { name: /confirm & add/i }));

    await waitFor(() =>
      expect(confirmGmailCapture).toHaveBeenCalledWith(
        'cap-1',
        expect.objectContaining({
          name: 'REWE Markt',
          amount: 42.8,
          category: ExpenseCategory.FOOD,
          owner: 'partner',
          vendor: 'REWE Markt',
        }),
      ),
    );
    expect(onAddExpense).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'exp-99', owner: 'partner' }),
    );
    await waitFor(() => expect(screen.queryByText('REWE Markt')).not.toBeInTheDocument());
  });

  it('omits the Confirm button on incoming and settlement captures and allows dismissing', async () => {
    const user = userEvent.setup();
    getGmailConnections.mockResolvedValue({ configured: true, connections: [meConn] });
    getPendingGmailCaptures.mockResolvedValue([
      makeCapture({
        id: 'cap-inc',
        owner: 'me',
        kind: 'incoming',
        counterparty: 'EMPLOYER GMBH',
        amount: 3200,
        raw_line: 'EMPLOYER GMBH: +3.200,00 EUR',
      }),
      makeCapture({
        id: 'cap-set',
        owner: 'me',
        kind: 'settlement',
        counterparty: 'ADVANZIA BANK',
        amount: 400,
        raw_line: 'ADVANZIA BANK: -400,00 EUR',
      }),
    ]);

    render(<HouseholdGmailInbox onAddExpense={vi.fn()} />);

    await user.click(await screen.findByRole('button', { name: /EMPLOYER GMBH/i }));
    const incDialog = screen.getByRole('dialog', { name: /information only/i });
    expect(within(incDialog).queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument();
    await user.click(within(incDialog).getByRole('button', { name: /dismiss/i }));
    expect(dismissGmailCapture).toHaveBeenCalledWith('cap-inc');
    await waitFor(() => expect(screen.queryByText('EMPLOYER GMBH')).not.toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: /ADVANZIA BANK/i }));
    const setDialog = screen.getByRole('dialog', { name: /information only/i });
    expect(within(setDialog).queryByRole('button', { name: /confirm/i })).not.toBeInTheDocument();
  });
});
