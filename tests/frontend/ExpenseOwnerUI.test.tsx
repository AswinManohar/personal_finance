import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Expenses } from '../../components/Expenses';
import { Expense, ExpenseCategory, IncomeState } from '../../types';
import { localYmd } from '../../utils/expenseDate';

const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localYmd(d);
};

function Harness({
  initial = [],
  onSync,
}: {
  initial?: Expense[];
  onSync?: (overrides?: any) => Promise<void>;
}) {
  const [expenses, setExpenses] = useState<Expense[]>(initial);
  const [income, setIncome] = useState<IncomeState>({ salaryMe: 0, salaryPartner: 0 });
  return (
    <Expenses
      expenses={expenses}
      setExpenses={setExpenses}
      income={income}
      setIncome={setIncome}
      onSync={onSync}
    />
  );
}

const totalSpentText = () =>
  screen.getByText('One-off spend').parentElement?.textContent ?? '';

describe('Expense owner logging, badges, and filters', () => {
  it('logs a Partner expense, displays the Partner badge, and resets Paid by to Me', async () => {
    const user = userEvent.setup();
    const onSync = vi.fn().mockResolvedValue(undefined);
    render(<Harness onSync={onSync} />);

    const paidByGroup = screen.getByRole('group', { name: 'Paid by' });
    await user.click(within(paidByGroup).getByRole('button', { name: 'Partner' }));
    await user.type(screen.getAllByPlaceholderText('0.00')[0], '45');
    await user.type(screen.getByPlaceholderText('e.g. Weekly Groceries'), 'Bakery');
    await user.click(screen.getByRole('button', { name: 'Add Expense' }));

    const pushed = onSync.mock.calls.at(-1)![0].expenses[0];
    expect(pushed).toMatchObject({ name: 'Bakery', amount: 45, owner: 'partner' });

    const recentCard = screen.getByText('Recent').closest('div')!.parentElement!.parentElement!;
    const bakeryRow = within(recentCard).getByText('Bakery').parentElement!;
    expect(within(bakeryRow).getByText('Partner')).toBeInTheDocument();

    expect(within(paidByGroup).getByRole('button', { name: 'Me' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('filters Breakdown and Recent by All, Me, and Partner and shows Partner badge in drilldown & recurring rows', async () => {
    const user = userEvent.setup();
    const initial: Expense[] = [
      {
        id: 'me-1',
        name: 'My Lunch',
        amount: 20,
        category: ExpenseCategory.FOOD,
        isRecurring: false,
        date: daysAgo(1),
        owner: 'me',
      },
      {
        id: 'partner-1',
        name: 'Partner Groceries',
        amount: 80,
        category: ExpenseCategory.FOOD,
        isRecurring: false,
        date: daysAgo(1),
        owner: 'partner',
      },
      {
        id: 'partner-sub',
        name: 'Yoga Club',
        amount: 50,
        category: ExpenseCategory.ENTERTAINMENT,
        isRecurring: true,
        recurringFrequency: 'monthly',
        isSubscription: true,
        date: daysAgo(2),
        owner: 'partner',
      },
    ];

    render(<Harness initial={initial} />);

    // Combined default ("All")
    expect(totalSpentText()).toContain('€100');
    expect(screen.getByText('My Lunch')).toBeInTheDocument();
    expect(screen.getByText('Partner Groceries')).toBeInTheDocument();

    // Partner badge on recurring/subscription row
    const recurringRow = screen
      .getAllByTestId('recurring-row')
      .find(row => row.textContent?.includes('Yoga Club'));
    expect(recurringRow?.textContent).toContain('Partner');

    // Breakdown drilldown shows Partner pill
    await user.click(screen.getByRole('button', { name: /^Food, €100\.00/ }));
    expect(screen.getAllByText('Partner Groceries').length).toBeGreaterThanOrEqual(2);

    // Filter to Me
    const breakdownFilter = screen.getByRole('group', { name: 'Filter Breakdown by owner' });
    await user.click(within(breakdownFilter).getByRole('button', { name: 'Me' }));
    expect(totalSpentText()).toContain('€20');
    expect(screen.getAllByText('My Lunch').length).toBeGreaterThan(0);
    expect(screen.queryByText('Partner Groceries')).not.toBeInTheDocument();

    // Filter to Partner
    const recentFilter = screen.getByRole('group', { name: 'Filter Recent by owner' });
    await user.click(within(recentFilter).getByRole('button', { name: 'Partner' }));
    expect(totalSpentText()).toContain('€80');
    expect(screen.queryByText('My Lunch')).not.toBeInTheDocument();
    expect(screen.getAllByText('Partner Groceries').length).toBeGreaterThan(0);

    // Back to All
    await user.click(within(recentFilter).getByRole('button', { name: 'All' }));
    expect(totalSpentText()).toContain('€100');
  });
});
