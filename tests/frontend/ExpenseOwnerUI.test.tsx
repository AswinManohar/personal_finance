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

const heroSpentText = () => screen.getByTestId('hero-spent').textContent ?? '';

describe('Expense owner logging, badges, and filters', () => {
  it('logs a Partner expense, displays the Partner badge, and resets Paid by to Me', async () => {
    const user = userEvent.setup();
    const onSync = vi.fn().mockResolvedValue(undefined);
    render(<Harness onSync={onSync} />);

    await user.click(screen.getByRole('button', { name: 'Log expense' }));
    const dialog = screen.getByRole('dialog', { name: 'Log expense' });
    const paidByGroup = within(dialog).getByRole('group', { name: 'Paid by' });
    await user.click(within(paidByGroup).getByRole('button', { name: 'Partner' }));
    await user.type(within(dialog).getByLabelText('Amount'), '45');
    await user.type(within(dialog).getByLabelText('Description'), 'Bakery');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    const pushed = onSync.mock.calls.at(-1)![0].expenses[0];
    expect(pushed).toMatchObject({ name: 'Bakery', amount: 45, owner: 'partner' });

    const txSection = screen.getByTestId('transactions-section');
    const bakeryRow = within(txSection).getByText('Bakery').parentElement!;
    expect(within(bakeryRow).getByText('Partner')).toBeInTheDocument();

    // Reopening the sheet resets Paid by to Me
    await user.click(screen.getByRole('button', { name: 'Log expense' }));
    const reopened = screen.getByRole('dialog', { name: 'Log expense' });
    expect(
      within(within(reopened).getByRole('group', { name: 'Paid by' })).getByRole('button', {
        name: 'Me',
      }),
    ).toHaveAttribute('aria-pressed', 'true');
  });

  it('filters spend, categories, recurring, and transactions by All, Me, and Partner and shows Partner badges', async () => {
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
    expect(heroSpentText()).toBe('€100.00');
    expect(screen.getByText('My Lunch')).toBeInTheDocument();
    expect(screen.getByText('Partner Groceries')).toBeInTheDocument();

    // Partner badge on recurring/subscription row
    const recurringRow = screen
      .getAllByTestId('recurring-row')
      .find(row => row.textContent?.includes('Yoga Club'));
    expect(recurringRow?.textContent).toContain('Partner');

    // Filter to Me
    const ownerFilter = screen.getByRole('group', { name: 'Filter by owner' });
    await user.click(within(ownerFilter).getByRole('button', { name: 'Me' }));
    expect(heroSpentText()).toBe('€20.00');
    expect(screen.getByText('My Lunch')).toBeInTheDocument();
    expect(screen.queryByText('Partner Groceries')).not.toBeInTheDocument();

    // Filter to Partner
    await user.click(within(ownerFilter).getByRole('button', { name: 'Partner' }));
    expect(heroSpentText()).toBe('€80.00');
    expect(screen.queryByText('My Lunch')).not.toBeInTheDocument();
    expect(screen.getByText('Partner Groceries')).toBeInTheDocument();

    // Back to All
    await user.click(within(ownerFilter).getByRole('button', { name: 'All' }));
    expect(heroSpentText()).toBe('€100.00');
  });
});
