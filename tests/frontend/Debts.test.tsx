import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Debts } from '../../components/Debts';
import { Loan, NetWorthState } from '../../types';

const loans: Loan[] = [
  { id: 'l1', name: 'Sparkasse Loan', lender: 'Sparkasse', balance: 36000, interestRate: 7.5, monthlyPayment: 500 },
  { id: 'l2', name: 'Dispo', balance: 1200, interestRate: 11, monthlyPayment: 50 },
];

const nw = { accumulatedSavings: 38000 } as NetWorthState;

describe('Debts tab', () => {
  it('orders loans by interest rate (avalanche) and names the highest-APR loan in the tip', () => {
    render(<Debts loans={loans} setLoans={() => {}} netWorthData={nw} />);
    const rows = screen.getAllByTestId('loan-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Dispo');
    expect(rows[0].textContent).toContain('11% APR');
    expect(rows[1].textContent).toContain('Sparkasse Loan');
    expect(rows[1].textContent).toContain('Sparkasse · 7.5% APR');
    expect(
      screen.getByText(/Dispo has the highest rate at 11%\. Extra payments there save the most interest\./),
    ).toBeTruthy();
  });

  it('shows total debt, combined monthly payment, and cleared state when empty', () => {
    const { unmount } = render(<Debts loans={loans} setLoans={() => {}} netWorthData={nw} />);
    expect(screen.getByTestId('debts-total-hero').textContent).toBe('€37,200');
    expect(document.body.textContent).toContain('€550/mo');
    unmount();

    render(<Debts loans={[]} setLoans={() => {}} netWorthData={nw} />);
    expect(screen.getByTestId('debts-total-hero').textContent).toBe('€0');
    expect(screen.getByText('All debts cleared')).toBeTruthy();
  });

  it('applies an extra payment inline and persists via setLoans and onSync', async () => {
    const setLoans = vi.fn();
    const onSync = vi.fn().mockResolvedValue(undefined);
    render(<Debts loans={loans} setLoans={setLoans} netWorthData={nw} onSync={onSync} />);

    const extraButtons = screen.getAllByRole('button', { name: /extra payment/i });
    fireEvent.click(extraButtons[0]); // Dispo (highest rate, first in avalanche order)

    // Invalid empty submit surfaces an error instead of failing silently
    fireEvent.click(screen.getByRole('button', { name: /^pay$/i }));
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(setLoans).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText('Amount'), { target: { value: '400' } });
    fireEvent.click(screen.getByRole('button', { name: /^pay$/i }));

    expect(setLoans).toHaveBeenCalledTimes(1);
    const updated = setLoans.mock.calls[0][0] as Loan[];
    const dispo = updated.find(l => l.id === 'l2')!;
    expect(dispo.balance).toBe(800);
    expect(onSync).toHaveBeenCalledWith({ loans: updated });
  });

  it('logs a monthly installment on a scheduled loan and updates paid percentage', () => {
    const scheduledLoan: Loan = {
      id: 's1',
      name: 'Car Loan',
      balance: 5000,
      interestRate: 0,
      monthlyPayment: 500,
      termMonths: 10,
      installmentsPaid: 4,
    };
    const Harness = () => {
      const [list, setList] = React.useState<Loan[]>([scheduledLoan]);
      return <Debts loans={list} setLoans={setList} netWorthData={nw} />;
    };

    render(<Harness />);
    expect(document.body.textContent).toContain('40% PAID');
    expect(document.body.textContent).toContain('€3,000');

    fireEvent.click(screen.getByRole('button', { name: /log payment/i }));
    expect(document.body.textContent).toContain('50% PAID');
    expect(document.body.textContent).toContain('€2,500');
  });

  it('deletes a loan when its delete button is clicked', () => {
    const setLoans = vi.fn();
    render(<Debts loans={loans} setLoans={setLoans} netWorthData={nw} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Dispo' }));
    expect(setLoans).toHaveBeenCalledWith([loans[0]]);
  });
});

describe('Adding a loan', () => {
  const Harness = () => {
    const [list, setList] = React.useState<Loan[]>([]);
    return (
      <Debts
        loans={list}
        setLoans={setList}
        netWorthData={{ accumulatedSavings: 5000 } as NetWorthState}
      />
    );
  };

  const fill = async (user: ReturnType<typeof userEvent.setup>, vals: Record<string, string>) => {
    for (const [label, value] of Object.entries(vals)) {
      const field = screen.getByLabelText(new RegExp(label, 'i'));
      await user.clear(field);
      await user.type(field, value);
    }
  };

  it('adds a loan from its schedule with live balance preview', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: /add loan/i }));
    await user.type(screen.getByLabelText(/^name$/i), 'Car Loan');
    await fill(user, {
      'apr': '5',
      'monthly payment': '188.71',
      'term': '60',
      'installments paid': '0',
    });

    const preview = screen.getByText(/outstanding balance/i).closest('div')!;
    expect(preview.textContent).toMatch(/€10,0\d\d/);

    await user.click(screen.getByRole('button', { name: /save loan/i }));
    const row = await screen.findByTestId('loan-row');
    expect(row.textContent).toContain('Car Loan');
    expect(row.textContent).toMatch(/10,0\d\d/);
  });

  it('adds a loan directly by balance', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: /add loan/i }));
    await user.click(screen.getByRole('button', { name: /^balance$/i }));
    await user.type(screen.getByLabelText(/^name$/i), 'Student Loan');
    await fill(user, {
      'apr': '3.2',
      'monthly payment': '200',
      'balance': '8500',
    });
    await user.click(screen.getByRole('button', { name: /save loan/i }));

    const row = await screen.findByTestId('loan-row');
    expect(row.textContent).toContain('Student Loan');
    expect(row.textContent).toContain('€8,500');
  });

  it('shows validation errors instead of failing silently', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: /add loan/i }));
    await user.click(screen.getByRole('button', { name: /save loan/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/name/i);

    await user.type(screen.getByLabelText(/^name$/i), 'Car Loan');
    await user.click(screen.getByRole('button', { name: /save loan/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/interest rate/i);
  });

  it('rejects paying more installments than the loan term', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: /add loan/i }));
    await user.type(screen.getByLabelText(/^name$/i), 'Car Loan');
    await fill(user, {
      'apr': '5',
      'monthly payment': '200',
      'term': '12',
      'installments paid': '20',
    });
    await user.click(screen.getByRole('button', { name: /save loan/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/between 0 and 12/i);
    expect(screen.queryByTestId('loan-row')).toBeNull();
  });
});
