import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * Shell-level tests: the 5-tab Cashflow Lite bottom bar, the header Settings &
 * Tools sheet, and the destinations wired through the shell.
 */

const { importedExpense, report } = vi.hoisted(() => {
  const importedExpense = {
    id: 'e-imported',
    name: 'Lieferando',
    amount: 28.9,
    category: 'Food',
    isRecurring: false,
    date: '2026-06-05',
  };
  const tx = {
    date: '2026-06-05',
    description: 'Lieferando',
    amount: 28.9,
    category: 'Food',
    direction: 'debit' as const,
  };
  return {
    importedExpense,
    report: {
      transactions: [tx],
      flags: [],
      crosscheck: { missing_in_app: [tx], missing_on_statement: [], amount_mismatch: [] },
      redaction_preview: { masked_counts: {} },
      totals: { statement_spend: 28.9, flagged_spend: 0, coverage_pct: 0 },
    },
  };
});

vi.mock('../../services/statementReview', () => ({
  reviewStatement: vi.fn().mockResolvedValue(report),
  importTransaction: vi.fn().mockResolvedValue(importedExpense),
}));

vi.mock('../../services/chatService', () => ({
  fetchChatStatus: vi.fn().mockResolvedValue({
    configured: true,
    model: 'gpt-5.1',
    expense_count: 5,
    me_expense_count: 3,
    partner_expense_count: 2,
    pending_captures_count: 0,
    connected_owners: ['me', 'partner'],
  }),
  askFinanceChat: vi.fn(),
}));

const { pushToCloud, pullFromCloud } = vi.hoisted(() => ({
  pushToCloud: vi.fn().mockResolvedValue(true),
  pullFromCloud: vi.fn().mockResolvedValue({ data: {}, updatedAt: '2026-07-31T00:00:00.000Z' }),
}));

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
      onAuthStateChange: vi.fn().mockReturnValue({
        data: { subscription: { unsubscribe: vi.fn() } },
      }),
    },
  },
}));

import App from '../../App';

beforeEach(() => {
  window.localStorage.clear();
  pushToCloud.mockClear();
});

afterEach(() => {
  window.localStorage.clear();
});

const renderApp = async () => {
  render(<App />);
  await screen.findByRole('navigation', { name: 'Primary' });
};

const bottomNav = () => screen.getByRole('navigation', { name: 'Primary' });
const settingsButton = () => screen.getByRole('button', { name: /settings and tools/i });
const moreSheet = () => screen.getByRole('dialog', { name: /settings and tools/i });

describe('Bottom navigation', () => {
  it('offers the five Cashflow Lite primary tabs and defaults to Expenses', async () => {
    await renderApp();
    const nav = within(bottomNav());
    expect(nav.getAllByRole('button')).toHaveLength(5);
    for (const name of ['Expenses', 'Net worth', 'Debts', 'Projection', 'Chat']) {
      expect(nav.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(nav.getByRole('button', { name: 'Expenses' })).toHaveAttribute('aria-current', 'page');
  });

  it('switches screens across Debts, Projection, and Chat', async () => {
    const user = userEvent.setup();
    await renderApp();

    await user.click(within(bottomNav()).getByRole('button', { name: /debts/i }));
    expect(await screen.findByText('Total debt')).toBeInTheDocument();
    expect(within(bottomNav()).getByRole('button', { name: /debts/i })).toHaveAttribute(
      'aria-current',
      'page',
    );

    await user.click(within(bottomNav()).getByRole('button', { name: /projection/i }));
    expect(await screen.findByText(/Projected cash in 2 years/i)).toBeInTheDocument();

    await user.click(within(bottomNav()).getByRole('button', { name: /chat/i }));
    expect(await screen.findByText('Ask anything about your money.')).toBeInTheDocument();
  });
});

describe('Settings & Tools sheet', () => {
  it('is closed until the header Settings button is pressed', async () => {
    const user = userEvent.setup();
    await renderApp();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(settingsButton());
    expect(moreSheet()).toBeInTheDocument();
  });

  it('lists secondary utility destinations', async () => {
    const user = userEvent.setup();
    await renderApp();
    await user.click(settingsButton());

    for (const label of [
      'Data & Gmail Sync',
      'Statement Review',
      'Portfolio',
      'Stocks',
      'Savings Hub',
      'FIRE',
      'Goals',
      'Calculator',
    ]) {
      expect(
        within(moreSheet()).getByRole('button', { name: new RegExp(label, 'i') }),
      ).toBeInTheDocument();
    }
  });

  it('navigates and closes when a destination is chosen', async () => {
    const user = userEvent.setup();
    await renderApp();

    await user.click(settingsButton());
    await user.click(within(moreSheet()).getByRole('button', { name: /^FIRE/i }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('FIRE Calculator')).toBeInTheDocument();
  });

  it('marks the header Settings button active while a secondary screen is open', async () => {
    const user = userEvent.setup();
    await renderApp();

    await user.click(settingsButton());
    await user.click(within(moreSheet()).getByRole('button', { name: /^Goals/i }));

    await waitFor(() =>
      expect(settingsButton()).toHaveAttribute('aria-current', 'page'),
    );
  });

  it('closes on Escape without navigating', async () => {
    const user = userEvent.setup();
    await renderApp();

    await user.click(settingsButton());
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(bottomNav()).getByRole('button', { name: /expenses/i })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('closes on a scrim tap', async () => {
    const user = userEvent.setup();
    await renderApp();

    await user.click(settingsButton());
    await user.click(screen.getByTestId('more-sheet-scrim'));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('Statement import', () => {
  it('an imported transaction reaches the Expenses screen and is pushed', async () => {
    const user = userEvent.setup();
    await renderApp();

    await user.click(settingsButton());
    await user.click(within(moreSheet()).getByRole('button', { name: /^Statement Review/i }));

    const file = new File([new Uint8Array([1])], 'stmt.pdf', { type: 'application/pdf' });
    await user.upload(await screen.findByLabelText(/statement pdf/i), file);
    await user.click(screen.getByRole('button', { name: /review statement/i }));
    await user.click(await screen.findByRole('button', { name: /add to expenses/i }));

    await waitFor(() =>
      expect(pushToCloud).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ expenses: expect.arrayContaining([importedExpense]) }),
      ),
    );

    await user.click(within(bottomNav()).getByRole('button', { name: /expenses/i }));
    await user.click(
      within(screen.getByRole('group', { name: /time span/i })).getByRole('button', { name: 'All' }),
    );
    expect(await screen.findByText('Lieferando')).toBeInTheDocument();
  });
});

describe('Automatic sync', () => {
  it('pushes local-only expenses back up after the login pull', async () => {
    window.localStorage.setItem(
      'expenses',
      JSON.stringify([
        {
          id: 'local-only',
          name: 'Added while sync was broken',
          amount: 12,
          category: 'Food',
          isRecurring: false,
          date: '2026-07-30',
        },
      ]),
    );

    await renderApp();

    await waitFor(() =>
      expect(pushToCloud).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({
          expenses: expect.arrayContaining([
            expect.objectContaining({ id: 'local-only' }),
          ]),
        }),
      ),
    );
  });
});

describe('Cloud is the source of truth', () => {
  it('does not render cached figures before the cloud has answered', async () => {
    window.localStorage.setItem(
      'expenses',
      JSON.stringify([
        {
          id: 'cached',
          name: 'Stale cached row',
          amount: 999,
          category: 'Food',
          isRecurring: false,
          date: '2026-07-01',
        },
      ]),
    );
    let release!: (v: any) => void;
    pullFromCloud.mockReturnValueOnce(
      new Promise(res => {
        release = res;
      }),
    );

    render(<App />);

    expect(await screen.findByText(/loading your data/i)).toBeInTheDocument();
    expect(screen.queryByText('Stale cached row')).not.toBeInTheDocument();

    release({ data: {}, deletedExpenseIds: [], updatedAt: '2026-07-31T00:00:00.000Z' });
    await screen.findByRole('navigation', { name: 'Primary' });
  });

  it('offers a retry instead of showing zeroes when the pull fails', async () => {
    pullFromCloud.mockRejectedValueOnce(new Error('column user_expenses.is_essential does not exist'));

    render(<App />);

    expect(await screen.findByText(/could not reach the cloud/i)).toBeInTheDocument();
    expect(screen.getByText(/nothing has been lost/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Primary' })).not.toBeInTheDocument();
  });

  it('recovers when the retry succeeds', async () => {
    const user = userEvent.setup();
    pullFromCloud.mockRejectedValueOnce(new Error('network down'));

    render(<App />);
    await user.click(await screen.findByRole('button', { name: /try again/i }));

    expect(await screen.findByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
  });
});

describe('Gmail OAuth redirect toast', () => {
  it('toasts and cleans gmail_connected query param on load', async () => {
    window.history.replaceState({}, '', '/?gmail_connected=partner');
    await renderApp();

    expect(await screen.findByText("Connected Partner's Gmail")).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });
});
