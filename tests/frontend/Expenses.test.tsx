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
  initialIncome = { salaryMe: 0, salaryPartner: 0 },
  onSync,
}: {
  initial?: Expense[];
  initialIncome?: IncomeState;
  onSync?: (overrides?: any) => Promise<void>;
}) {
  const [expenses, setExpenses] = useState<Expense[]>(initial);
  const [income, setIncome] = useState<IncomeState>(initialIncome);
  const [tombstones, setTombstones] = useState<string[]>([]);
  return (
    <Expenses
      expenses={expenses}
      setExpenses={setExpenses}
      income={income}
      setIncome={setIncome}
      onSync={onSync}
      onExpenseDeleted={id => {
        const next = tombstones.includes(id) ? tombstones : [...tombstones, id];
        setTombstones(next);
        return next;
      }}
      onExpenseRestored={id => {
        const next = tombstones.filter(t => t !== id);
        setTombstones(next);
        return next;
      }}
    />
  );
}

const openLogSheet = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Log expense' }));
  return screen.getByRole('dialog', { name: 'Log expense' });
};

const heroSpentText = () => screen.getByTestId('hero-spent').textContent ?? '';

describe('Expense logging', () => {
  it('logs a new expense from the bottom sheet and shows it in Transactions + hero total', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    expect(screen.getByText('No transactions yet.')).toBeInTheDocument();

    const dialog = await openLogSheet(user);
    await user.type(within(dialog).getByLabelText('Amount'), '30');
    await user.type(within(dialog).getByLabelText('Description'), 'Coffee');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(screen.queryByRole('dialog', { name: 'Log expense' })).not.toBeInTheDocument();
    const txSection = screen.getByTestId('transactions-section');
    expect(within(txSection).getByText('Coffee')).toBeInTheDocument();
    expect(within(txSection).getByText('€30.00')).toBeInTheDocument();
    expect(heroSpentText()).toBe('€30.00');
  });

  it('rejects invalid input (no description, or non-positive amount)', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    await user.type(within(dialog).getByLabelText('Amount'), '50');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(screen.getByText('No transactions yet.')).toBeInTheDocument();

    await user.clear(within(dialog).getByLabelText('Amount'));
    await user.type(within(dialog).getByLabelText('Amount'), '0');
    await user.type(within(dialog).getByLabelText('Description'), 'Free sample');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(screen.getByText('No transactions yet.')).toBeInTheDocument();
  });
});

describe('Monthly visibility (time filtering)', () => {
  const data: Expense[] = [
    { id: '1', name: 'This month', amount: 100, category: ExpenseCategory.FOOD, isRecurring: false, date: daysAgo(10) },
    { id: '2', name: 'Old', amount: 500, category: ExpenseCategory.FOOD, isRecurring: false, date: daysAgo(45) },
  ];

  it('30D view shows only expenses within the last 30 days', () => {
    render(<Harness initial={data} />);
    expect(screen.getByText('Spent · last 30 days')).toBeInTheDocument();
    expect(heroSpentText()).toBe('€100.00');
    const txSection = screen.getByTestId('transactions-section');
    expect(within(txSection).getByText('This month')).toBeInTheDocument();
    expect(within(txSection).queryByText('Old')).not.toBeInTheDocument();
  });

  it('All view includes the whole history', async () => {
    const user = userEvent.setup();
    render(<Harness initial={data} />);
    const spanGroup = screen.getByRole('group', { name: 'Time span' });
    await user.click(within(spanGroup).getByRole('button', { name: 'All' }));
    expect(screen.getByText('Spent · all time')).toBeInTheDocument();
    expect(heroSpentText()).toBe('€600.00');
    const txSection = screen.getByTestId('transactions-section');
    expect(within(txSection).getByText('This month')).toBeInTheDocument();
    expect(within(txSection).getByText('Old')).toBeInTheDocument();
  });
});

describe('Category breakdown & filtering', () => {
  it('calculates category percentages and filters Transactions when a category is clicked', async () => {
    const user = userEvent.setup();
    const data: Expense[] = [
      { id: '1', name: 'Groceries', amount: 80, category: ExpenseCategory.FOOD, isRecurring: false, date: daysAgo(2) },
      { id: '2', name: 'Bus', amount: 20, category: ExpenseCategory.TRANSPORT, isRecurring: false, date: daysAgo(2) },
    ];
    render(<Harness initial={data} />);

    expect(heroSpentText()).toBe('€100.00');
    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(screen.getByText('20%')).toBeInTheDocument();

    // Filter Transactions to Food
    await user.click(screen.getByRole('button', { name: /Food/i }));
    const txSection = screen.getByTestId('transactions-section');
    expect(within(txSection).getByRole('heading', { name: 'Food' })).toBeInTheDocument();
    expect(within(txSection).getByText('Groceries')).toBeInTheDocument();
    expect(within(txSection).queryByText('Bus')).not.toBeInTheDocument();

    // Clear filter restores all transactions
    await user.click(screen.getByRole('button', { name: 'Clear filter' }));
    expect(within(txSection).getByRole('heading', { name: 'Transactions' })).toBeInTheDocument();
    expect(within(txSection).getByText('Bus')).toBeInTheDocument();
  });

  it('Recurring header totals bills at their monthly equivalent', () => {
    const data: Expense[] = [
      { id: '1', name: 'Rent', amount: 1200, category: ExpenseCategory.HOUSING, isRecurring: true, recurringFrequency: 'monthly', date: daysAgo(1) },
      { id: '2', name: 'Insurance', amount: 600, category: ExpenseCategory.OTHER, isRecurring: true, recurringFrequency: 'yearly', isEssential: true, date: daysAgo(1) },
    ];
    render(<Harness initial={data} />);
    const recurringSection = screen.getByTestId('recurring-section');
    expect(within(recurringSection).getByText('€1,250.00/mo')).toBeInTheDocument();
    expect(within(recurringSection).getByText('Rent')).toBeInTheDocument();
    expect(within(recurringSection).getByText('Monthly · Housing')).toBeInTheDocument();
    expect(within(recurringSection).getByText('Yearly · €600.00 · Other')).toBeInTheDocument();
  });
});

describe('Add validation feedback', () => {
  it('explains why nothing was added when the description is missing', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    await user.type(within(dialog).getByLabelText('Amount'), '99.99');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/description/i);
    expect(screen.getByText('No transactions yet.')).toBeInTheDocument();
  });

  it('explains why nothing was added when the amount is missing or zero', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    await user.type(within(dialog).getByLabelText('Description'), 'Coffee');
    await user.type(within(dialog).getByLabelText('Amount'), '0');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/amount/i);
    expect(screen.getByText('No transactions yet.')).toBeInTheDocument();
  });

  it('clears the message once a valid expense is added', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    await user.type(within(dialog).getByLabelText('Amount'), '12.34');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText('Description'), 'Coffee');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Coffee')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('Adding a subscription', () => {
  const sections = () => ({
    recurring: screen.getByTestId('recurring-section'),
    subscriptions: screen.getByTestId('subscriptions-section'),
  });

  const fillBasics = async (
    user: ReturnType<typeof userEvent.setup>,
    dialog: HTMLElement,
    name: string,
    amount: string,
  ) => {
    await user.type(within(dialog).getByLabelText('Amount'), amount);
    await user.type(within(dialog).getByLabelText('Description'), name);
  };

  it('shows Frequency only when recurring is enabled, and enabling Subscription turns Recurring on too', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    expect(within(dialog).queryByLabelText('Frequency')).not.toBeInTheDocument();

    await user.click(within(dialog).getByRole('switch', { name: 'Subscription' }));
    expect(within(dialog).getByRole('switch', { name: 'Subscription' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByRole('switch', { name: 'Recurring monthly' })).toHaveAttribute('aria-checked', 'true');
    expect(within(dialog).getByLabelText('Frequency')).toBeInTheDocument();

    // Turning Recurring off also turns Subscription off
    await user.click(within(dialog).getByRole('switch', { name: 'Recurring monthly' }));
    expect(within(dialog).getByRole('switch', { name: 'Subscription' })).toHaveAttribute('aria-checked', 'false');
    expect(within(dialog).queryByLabelText('Frequency')).not.toBeInTheDocument();
  });

  it('files a new subscription under Subscriptions even when nothing about it reads as one', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    await fillBasics(user, dialog, 'Kleiderei', '29');
    await user.click(within(dialog).getByRole('switch', { name: 'Subscription' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(within(sections().subscriptions).getByText('Kleiderei')).toBeInTheDocument();
    expect(within(sections().recurring).queryByText('Kleiderei')).not.toBeInTheDocument();
  });

  it('supports a weekly subscription', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    await fillBasics(user, dialog, 'Veg box', '18');
    await user.click(within(dialog).getByRole('switch', { name: 'Subscription' }));
    await user.selectOptions(within(dialog).getByLabelText('Frequency'), 'weekly');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(within(sections().subscriptions).getByText('Veg box')).toBeInTheDocument();
    expect(screen.getByText('Weekly · €18.00 · Food')).toBeInTheDocument();
  });

  it('keeps a name-matched item out of Subscriptions when saved as Recurring only', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    await fillBasics(user, dialog, 'Internet subscription', '49');
    await user.click(within(dialog).getByRole('switch', { name: 'Recurring monthly' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(within(sections().recurring).getByText('Internet subscription')).toBeInTheDocument();
    expect(within(sections().subscriptions).queryByText('Internet subscription')).not.toBeInTheDocument();
  });

  it('resets the switches after saving', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    await fillBasics(user, dialog, 'Kleiderei', '29');
    await user.click(within(dialog).getByRole('switch', { name: 'Subscription' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    const nextDialog = await openLogSheet(user);
    expect(within(nextDialog).getByRole('switch', { name: 'Recurring monthly' })).toHaveAttribute('aria-checked', 'false');
    expect(within(nextDialog).getByRole('switch', { name: 'Subscription' })).toHaveAttribute('aria-checked', 'false');
  });

  it('sends the subscription flag to the cloud', async () => {
    const user = userEvent.setup();
    const onSync = vi.fn().mockResolvedValue(undefined);
    render(<Harness onSync={onSync} />);

    const dialog = await openLogSheet(user);
    await fillBasics(user, dialog, 'Kleiderei', '29');
    await user.click(within(dialog).getByRole('switch', { name: 'Subscription' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    const pushed = onSync.mock.calls.at(-1)![0].expenses.at(-1);
    expect(pushed.isRecurring).toBe(true);
    expect(pushed.isSubscription).toBe(true);
  });

  it('leaves a one-off expense with no opinion on isSubscription', async () => {
    const user = userEvent.setup();
    const onSync = vi.fn().mockResolvedValue(undefined);
    render(<Harness onSync={onSync} />);

    const dialog = await openLogSheet(user);
    await fillBasics(user, dialog, 'Coffee', '4');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(onSync.mock.calls.at(-1)![0].expenses.at(-1).isSubscription).toBeUndefined();
  });
});

describe('Recurring / Subscriptions split', () => {
  it('routes a name-matched subscription to Subscriptions and an ordinary bill to Recurring', () => {
    const data: Expense[] = [
      { id: 'sub', name: 'Netflix', amount: 15, category: ExpenseCategory.ENTERTAINMENT, isRecurring: true, recurringFrequency: 'monthly', date: daysAgo(1) },
      { id: 'bill', name: 'Rent', amount: 1200, category: ExpenseCategory.HOUSING, isRecurring: true, recurringFrequency: 'monthly', date: daysAgo(1) },
    ];
    render(<Harness initial={data} />);

    const recurringCard = screen.getByTestId('recurring-section');
    const subscriptionsCard = screen.getByTestId('subscriptions-section');

    expect(within(recurringCard).getByText('Rent')).toBeInTheDocument();
    expect(within(recurringCard).queryByText('Netflix')).not.toBeInTheDocument();
    expect(within(subscriptionsCard).getByText('Netflix')).toBeInTheDocument();
    expect(within(subscriptionsCard).queryByText('Rent')).not.toBeInTheDocument();
  });

  it('routes a non-essential monthly Entertainment/Other item to Subscriptions by category heuristic alone', () => {
    const data: Expense[] = [
      { id: '1', name: 'Cinema Pass', amount: 12, category: ExpenseCategory.ENTERTAINMENT, isRecurring: true, recurringFrequency: 'monthly', isEssential: false, date: daysAgo(1) },
    ];
    render(<Harness initial={data} />);
    expect(within(screen.getByTestId('subscriptions-section')).getByText('Cinema Pass')).toBeInTheDocument();
  });

  it('keeps an essential monthly Entertainment item a bill, not a subscription', () => {
    const data: Expense[] = [
      { id: '1', name: 'Cinema Pass', amount: 12, category: ExpenseCategory.ENTERTAINMENT, isRecurring: true, recurringFrequency: 'monthly', isEssential: true, date: daysAgo(1) },
    ];
    render(<Harness initial={data} />);
    expect(within(screen.getByTestId('recurring-section')).getByText('Cinema Pass')).toBeInTheDocument();
  });

  it('shows native frequency and native amount alongside the monthly-equivalent figure', () => {
    const data: Expense[] = [
      { id: '1', name: 'Cleaning', amount: 95.2, category: ExpenseCategory.HOUSING, isRecurring: true, recurringFrequency: 'weekly', date: daysAgo(1) },
    ];
    render(<Harness initial={data} />);
    expect(screen.getByText('Weekly · €95.20 · Housing')).toBeInTheDocument();
    expect(screen.getByText('€412.53')).toBeInTheDocument();
  });

  it('Subscriptions footer reports active count and annualised total', () => {
    const data: Expense[] = [
      { id: '1', name: 'Netflix', amount: 15, category: ExpenseCategory.ENTERTAINMENT, isRecurring: true, recurringFrequency: 'monthly', date: daysAgo(1) },
      { id: '2', name: 'Spotify', amount: 10, category: ExpenseCategory.ENTERTAINMENT, isRecurring: true, recurringFrequency: 'monthly', date: daysAgo(1) },
    ];
    render(<Harness initial={data} />);
    expect(screen.getByText('2 active · €300.00 per year')).toBeInTheDocument();
  });
});

describe('Undo', () => {
  const groceries = (): Expense => ({
    id: 'g1',
    name: 'Groceries',
    amount: 12.54,
    category: ExpenseCategory.FOOD,
    isRecurring: false,
    date: localYmd(new Date()),
  });

  it('takes back an expense that was just added', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const dialog = await openLogSheet(user);
    await user.type(within(dialog).getByLabelText('Amount'), '30');
    await user.type(within(dialog).getByLabelText('Description'), 'Coffee');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Coffee')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(screen.queryByText('Coffee')).not.toBeInTheDocument();
    expect(screen.getByText('No transactions yet.')).toBeInTheDocument();
  });

  it('brings back an expense that was just deleted', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[groceries()]} />);

    await user.click(screen.getByRole('button', { name: 'Delete Groceries' }));
    expect(screen.queryByText('Groceries')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.getByText('Groceries')).toBeInTheDocument();
  });

  it('lifts the tombstone when a delete is undone, or the next pull re-deletes it', async () => {
    const user = userEvent.setup();
    const onSync = vi.fn().mockResolvedValue(undefined);
    render(<Harness initial={[groceries()]} onSync={onSync} />);

    await user.click(screen.getByRole('button', { name: 'Delete Groceries' }));
    expect(onSync.mock.calls.at(-1)![0].deletedExpenseIds).toEqual(['g1']);

    await user.click(screen.getByRole('button', { name: 'Undo' }));
    const restored = onSync.mock.calls.at(-1)![0];
    expect(restored.deletedExpenseIds).toEqual([]);
    expect(restored.expenses.map((e: Expense) => e.id)).toContain('g1');
  });

  it('restores a deleted subscription to the Subscriptions card, flag intact', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={[
          {
            id: 's1',
            name: 'Kleiderei',
            amount: 29,
            category: ExpenseCategory.FOOD,
            isRecurring: true,
            recurringFrequency: 'monthly',
            isSubscription: true,
            date: localYmd(new Date()),
          },
        ]}
      />,
    );

    const subscriptionsCard = () => screen.getByTestId('subscriptions-section');
    expect(within(subscriptionsCard()).getByText('Kleiderei')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete Kleiderei' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(within(subscriptionsCard()).getByText('Kleiderei')).toBeInTheDocument();
  });

  it('offers nothing to undo before anything has happened', () => {
    render(<Harness initial={[groceries()]} />);
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('clears the offer once it has been taken', async () => {
    const user = userEvent.setup();
    render(<Harness initial={[groceries()]} />);

    await user.click(screen.getByRole('button', { name: 'Delete Groceries' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('only ever offers the most recent action', async () => {
    const user = userEvent.setup();
    render(
      <Harness
        initial={[
          groceries(),
          {
            id: 'g2',
            name: 'MEGA LIMITED',
            amount: 47.6,
            category: ExpenseCategory.OTHER,
            isRecurring: false,
            date: localYmd(new Date()),
          },
        ]}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Delete Groceries' }));
    await user.click(screen.getByRole('button', { name: 'Delete MEGA LIMITED' }));
    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(screen.getByText('MEGA LIMITED')).toBeInTheDocument();
    expect(screen.queryByText('Groceries')).not.toBeInTheDocument();
  });
});

describe('Monthly incoming cash and per-person salaries', () => {
  it('lets the user add and alter both salaries and starts the month with combined incoming cash', async () => {
    const user = userEvent.setup();
    const onSync = vi.fn().mockResolvedValue(undefined);
    const now = new Date();
    const prevMonthDate = localYmd(new Date(now.getFullYear(), now.getMonth() - 1, 15));

    render(
      <Harness
        initial={[
          {
            id: 'old-month-oneoff',
            name: 'Last month jacket',
            amount: 999,
            category: ExpenseCategory.OTHER,
            isRecurring: false,
            date: prevMonthDate,
            owner: 'me',
          },
          {
            id: 'rent',
            name: 'Rent',
            amount: 1000,
            category: ExpenseCategory.HOUSING,
            isRecurring: true,
            recurringFrequency: 'monthly',
            date: prevMonthDate,
            owner: 'me',
          },
          {
            id: 'this-month-food',
            name: 'Fresh market',
            amount: 200,
            category: ExpenseCategory.FOOD,
            isRecurring: false,
            date: localYmd(now),
            owner: 'partner',
          },
        ]}
        onSync={onSync}
      />,
    );

    const card = screen.getByTestId('monthly-cashflow-card');
    await user.click(within(card).getByRole('button', { name: 'Set salaries' }));

    await user.type(within(card).getByLabelText(/my salary/i), '4000');
    await user.type(within(card).getByLabelText(/partner's salary/i), '2500');
    await user.click(within(card).getByRole('button', { name: 'Save salaries' }));

    expect(onSync).toHaveBeenCalledWith({
      income: { salaryMe: 4000, salaryPartner: 2500 },
    });

    // Starts the month with €6,500.00 incoming cash; ignores last month's €999 one-off,
    // deducts €1,000 recurring + €200 this-month one-off = €5,300.00 remaining.
    expect(screen.getByTestId('month-incoming-cash').textContent).toBe('€6,500.00');
    expect(screen.getByTestId('month-remaining-cash').textContent).toBe('€5,300.00');

    // Owner filter scopes incoming cash to each person's salary
    const ownerGroup = screen.getByRole('group', { name: 'Filter by owner' });
    await user.click(within(ownerGroup).getByRole('button', { name: 'Partner' }));
    expect(screen.getByTestId('month-incoming-cash').textContent).toBe('€2,500.00');
    expect(screen.getByTestId('month-remaining-cash').textContent).toBe('€2,300.00');

    await user.click(within(ownerGroup).getByRole('button', { name: 'Me' }));
    expect(screen.getByTestId('month-incoming-cash').textContent).toBe('€4,000.00');
    expect(screen.getByTestId('month-remaining-cash').textContent).toBe('€3,000.00');

    // Editing salaries later updates existing values
    await user.click(within(card).getByRole('button', { name: 'Edit salaries' }));
    const meInput = within(card).getByLabelText(/my salary/i);
    await user.clear(meInput);
    await user.type(meInput, '4500');
    await user.click(within(card).getByRole('button', { name: 'Save salaries' }));

    expect(onSync).toHaveBeenLastCalledWith({
      income: { salaryMe: 4500, salaryPartner: 2500 },
    });
    expect(screen.getByTestId('month-incoming-cash').textContent).toBe('€4,500.00');
    expect(screen.getByTestId('month-remaining-cash').textContent).toBe('€3,500.00');
  });

  it('logs a manual incoming entry, increases incoming cash & auto-saved amount, syncs entries, and updates on delete', async () => {
    const user = userEvent.setup();
    const onSync = vi.fn().mockResolvedValue(undefined);
    const now = new Date();

    render(
      <Harness
        initial={[
          {
            id: 'rent',
            name: 'Rent',
            amount: 1000,
            category: ExpenseCategory.HOUSING,
            isRecurring: true,
            recurringFrequency: 'monthly',
            date: localYmd(now),
            owner: 'me',
          },
        ]}
        initialIncome={{ salaryMe: 3000, salaryPartner: 1000 }}
        onSync={onSync}
      />,
    );

    // Baseline: €4,000 incoming - €1,000 spent = €3,000 auto-saved (75% saved)
    expect(screen.getByTestId('month-incoming-cash').textContent).toBe('€4,000.00');
    expect(screen.getByTestId('month-remaining-cash').textContent).toBe('€3,000.00');
    expect(screen.getByText('75% saved')).toBeInTheDocument();

    const dialog = await openLogSheet(user);
    const typeGroup = within(dialog).getByRole('group', { name: 'Entry type' });
    await user.click(within(typeGroup).getByRole('button', { name: 'Incoming' }));

    // Expense-only controls are hidden when logging incoming cash
    expect(within(dialog).queryByRole('group', { name: 'Category' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('switch', { name: 'Recurring monthly' })).not.toBeInTheDocument();

    await user.type(within(dialog).getByLabelText('Amount'), '500');
    await user.type(within(dialog).getByLabelText('Description'), 'Tax refund');
    await user.type(within(dialog).getByLabelText('Source'), 'Finanzamt');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(screen.queryByRole('dialog', { name: 'Log expense' })).not.toBeInTheDocument();

    // Incoming cash becomes €4,500.00 and auto-saved becomes €3,500.00
    expect(screen.getByTestId('month-incoming-cash').textContent).toBe('€4,500.00');
    expect(screen.getByTestId('month-remaining-cash').textContent).toBe('€3,500.00');
    expect(screen.getByText('Tax refund')).toBeInTheDocument();
    expect(screen.getByText('+€500.00')).toBeInTheDocument();

    expect(onSync).toHaveBeenCalledOnce();
    const syncedIncome = onSync.mock.calls[0][0].income;
    expect(syncedIncome.salaryMe).toBe(3000);
    expect(syncedIncome.salaryPartner).toBe(1000);
    expect(syncedIncome.entries).toHaveLength(1);
    expect(syncedIncome.entries[0]).toMatchObject({
      name: 'Tax refund',
      amount: 500,
      source: 'Finanzamt',
      owner: 'me',
    });

    // Deleting the incoming entry immediately restores incoming cash and auto-saved totals
    await user.click(screen.getByRole('button', { name: 'Delete incoming Tax refund' }));
    expect(screen.getByTestId('month-incoming-cash').textContent).toBe('€4,000.00');
    expect(screen.getByTestId('month-remaining-cash').textContent).toBe('€3,000.00');
    expect(screen.queryByText('Tax refund')).not.toBeInTheDocument();
    expect(onSync.mock.calls.at(-1)![0].income.entries).toEqual([]);
  });
});
