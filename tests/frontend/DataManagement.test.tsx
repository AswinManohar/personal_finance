import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataManagement } from '../../components/DataManagement';
import {
  Expense, PortfolioAsset, Stock, IncomeState, InvestmentState,
  SavingsGoal, FIREState, NetWorthState, EmergencyFundState, Loan,
} from '../../types';

const { generateIntegrationToken, getIntegrationTokens } = vi.hoisted(() => ({
  generateIntegrationToken: vi.fn().mockResolvedValue('ff_live_abc123'),
  getIntegrationTokens: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../services/supabaseService', () => ({
  pushToCloud: vi.fn().mockResolvedValue(true),
  pullFromCloud: vi.fn().mockResolvedValue({ data: {}, deletedExpenseIds: [], updatedAt: null }),
  isNetworkError: () => false,
  generateIntegrationToken,
  getIntegrationTokens,
  revokeIntegrationToken: vi.fn(),
}));

const noop = () => {};

const baseProps = {
  expenses: [] as Expense[],
  portfolio: [] as PortfolioAsset[],
  stocks: [] as Stock[],
  income: { salaryMe: 0, salaryPartner: 0 } as IncomeState,
  investment: {} as InvestmentState,
  goal: {} as SavingsGoal,
  fire: {} as FIREState,
  netWorthData: {} as NetWorthState,
  emergencyFund: { targetAmount: 0, currentAmount: 0 } as EmergencyFundState,
  loans: [] as Loan[],
  userId: 'user-1',
  accountEmail: 'a@example.com',
  lastSyncedAt: null,
  setExpenses: noop, setPortfolio: noop, setStocks: noop, setIncome: noop,
  setInvestment: noop, setGoal: noop, setFire: noop, setNetWorthData: noop,
  setEmergencyFund: noop, setLoans: noop,
  onLogout: noop,
};

beforeEach(() => {
  generateIntegrationToken.mockClear();
  getIntegrationTokens.mockClear().mockResolvedValue([]);
});

describe('DataManagement — integration tokens', () => {
  it('generates a plain read token by default', async () => {
    const user = userEvent.setup();
    render(<DataManagement {...baseProps} />);

    await user.click(await screen.findByRole('button', { name: /generate token/i }));

    await waitFor(() => expect(generateIntegrationToken).toHaveBeenCalledWith('user-1', 'Life OS Integration', 'read'));
  });

  it('generates a read_write token named for Hermes when "Can edit loans & stocks" is checked', async () => {
    const user = userEvent.setup();
    render(<DataManagement {...baseProps} />);

    await user.click(screen.getByRole('checkbox', { name: /can edit loans/i }));
    await user.click(screen.getByRole('button', { name: /generate token/i }));

    await waitFor(() => expect(generateIntegrationToken).toHaveBeenCalledWith(
      'user-1', 'Hermes (loans & stocks)', 'read_write',
    ));
  });

  it('shows a "can edit" badge next to a read_write token', async () => {
    getIntegrationTokens.mockResolvedValue([
      { id: 't1', token_name: 'Hermes (loans & stocks)', created_at: '2026-01-01T00:00:00Z', scope: 'read_write' },
      { id: 't2', token_name: 'Life OS Integration', created_at: '2026-01-01T00:00:00Z', scope: 'read' },
    ]);

    render(<DataManagement {...baseProps} />);

    expect(await screen.findByText('can edit')).toBeInTheDocument();
    // Exactly one badge — the read-scoped token gets none.
    expect(screen.getAllByText('can edit')).toHaveLength(1);
  });
});
