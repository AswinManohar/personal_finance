import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NetWorth } from '../../components/NetWorth';
import { Loan, NetWorthState } from '../../types';

const nw: NetWorthState = {
  goldInvestment: 0,
  otherAssets: 0,
  remainingLoan: 0,
  monthlyRecurringSavings: 0,
  accumulatedSavings: 1000,
};

const loans: Loan[] = [
  { id: 'l1', name: 'Sparkasse Loan', balance: 36000, interestRate: 7.5, monthlyPayment: 500 },
];

const renderNetWorth = (loanList: Loan[] = loans, nwOverride: NetWorthState = nw) =>
  render(
    <NetWorth
      netWorthData={nwOverride}
      setNetWorthData={() => {}}
      stocks={[]}
      portfolio={[]}
      history={[]}
      setHistory={() => {}}
      loans={loanList}
    />,
  );

describe('Net worth liabilities from loans', () => {
  it('uses the sum of tracked loans as total liabilities', () => {
    renderNetWorth();
    expect(screen.getByTestId('net-worth-liabilities-card').textContent).toContain('€36,000');
    // assets €1,000 − liabilities €36,000 → −€35,000
    expect(screen.getByTestId('net-worth-hero').textContent).toContain('−€35,000');
  });

  it('falls back to remainingLoan when no loans are tracked', () => {
    renderNetWorth([], { ...nw, remainingLoan: 500 });
    expect(screen.getByTestId('net-worth-liabilities-card').textContent).toContain('€500');
    // assets €1,000 − liabilities €500 → €500
    expect(screen.getByTestId('net-worth-hero').textContent).toBe('€500');
  });
});
