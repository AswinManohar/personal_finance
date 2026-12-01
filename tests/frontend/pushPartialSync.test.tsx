import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * A push must never carry a blob section (loans, stocks, …) that has not
 * changed since the last pull/push — otherwise this client's stale in-memory
 * copy silently overwrites an edit an external agent (Hermes, via an
 * integration token) just wrote straight into the database.
 *
 * Simulates: login pull populates loans/stocks, then the user adds an
 * expense and syncs. The resulting push must omit `loans` and `stocks`
 * entirely.
 */

const { pushToCloud, pullFromCloud, loan, stock } = vi.hoisted(() => {
  const loan = { id: 'loan-1', name: 'Car loan', principal: 10000, remaining: 8000, interestRate: 4, minPayment: 200 };
  const stock = { id: 'stock-1', symbol: 'AAPL', quantity: 5, buyPrice: 150, frequency: 'One-time' };
  return {
    loan,
    stock,
    pushToCloud: vi.fn().mockResolvedValue(true),
    pullFromCloud: vi.fn().mockResolvedValue({
      data: { expenses: [], loans: [loan], stocks: [stock] },
      deletedExpenseIds: [],
      updatedAt: '2026-07-31T00:00:00.000Z',
    }),
  };
});

vi.mock('../../services/supabaseService', () => ({
  pushToCloud,
  pullFromCloud,
  isNetworkError: () => false,
  signOut: vi.fn().mockResolvedValue({ error: null }),
  signInWithGoogle: vi.fn(),
  recordSavingsHistory: vi.fn().mockResolvedValue(true),
  getSavingsHistory: vi.fn().mockResolvedValue([]),
  deleteHistoryRecord: vi.fn(),
  generateIntegrationToken: vi.fn(),
  getIntegrationTokens: vi.fn().mockResolvedValue([]),
  revokeIntegrationToken: vi.fn(),
  supabase: {
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { user: { id: 'user-1', user_metadata: { email: 'a@example.com' } } } },
      }),
      onAuthStateChange: vi.fn().mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }),
    },
  },
}));

import App from '../../App';

beforeEach(() => { window.localStorage.clear(); pushToCloud.mockClear(); });
afterEach(() => { window.localStorage.clear(); });

describe('push after adding an expense only', () => {
  it('does not include loans or stocks in the push payload', async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByRole('navigation', { name: 'Primary' });

    // The pull queues one automatic push-back; let it land first.
    await waitFor(() => expect(pushToCloud).toHaveBeenCalledTimes(1));

    await user.click(within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('button', { name: /expenses/i }));
    await user.click(screen.getByRole('button', { name: /log expense/i }));

    const sheet = screen.getByRole('dialog', { name: /log expense/i });
    await user.type(within(sheet).getByPlaceholderText('0.00'), '12');
    await user.type(within(sheet).getByPlaceholderText('Description'), 'Coffee');
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(pushToCloud).toHaveBeenCalledTimes(2));
    const lastPushPayload = pushToCloud.mock.calls[1][1];

    expect(lastPushPayload).not.toHaveProperty('loans');
    expect(lastPushPayload).not.toHaveProperty('stocks');
    expect(lastPushPayload.expenses.map((e: { name: string }) => e.name)).toContain('Coffee');
  });
});
