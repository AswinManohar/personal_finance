import React, { useMemo, useState } from 'react';
import { EmergencyFundState, Expense, Loan, NetWorthState } from '../types';
import { Plus, Trash2, X } from 'lucide-react';
import { FormError } from './ui';
import {
  currentBalance,
  num,
  remainingBalance,
  sortByAvalanche,
  totalLoanBalance,
} from '../utils/finance';
import { newId } from '../utils/id';

export interface DebtsProps {
  loans: Loan[];
  setLoans: React.Dispatch<React.SetStateAction<Loan[]>>;
  netWorthData: NetWorthState;
  expenses?: Expense[];
  emergencyFund?: EmergencyFundState;
  onSync?: (overrides?: Record<string, unknown>) => Promise<void>;
}

type AddLoanMode = 'schedule' | 'balance';

const fmtEur = (n: number): string => {
  const v = num(n);
  return (v < 0 ? '−€' : '€') + Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
};

const addMonthsLabel = (months: number, baseDate: Date = new Date()): string => {
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth() + months, 1);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
};

const isScheduledLoan = (loan: Loan): boolean =>
  num(loan.termMonths) > 0 && num(loan.monthlyPayment) > 0;

export const loanPayoffMonths = (loan: Loan): number => {
  const bal = currentBalance(loan);
  if (bal <= 0) return 0;
  if (isScheduledLoan(loan)) {
    return Math.max(0, Math.floor(num(loan.termMonths)) - Math.floor(num(loan.installmentsPaid)));
  }
  const pmt = num(loan.monthlyPayment);
  if (pmt <= 0) return Infinity;
  const r = num(loan.interestRate) / 1200;
  if (r === 0) return Math.ceil(bal / pmt);
  if (pmt <= bal * r) return Infinity;
  return Math.ceil(-Math.log(1 - (r * bal) / pmt) / Math.log(1 + r));
};

export const Debts: React.FC<DebtsProps> = ({ loans, setLoans, onSync }) => {
  const [payId, setPayId] = useState<string | null>(null);
  const [payAmt, setPayAmt] = useState('');
  const [payError, setPayError] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [mode, setMode] = useState<AddLoanMode>('schedule');
  const [newName, setNewName] = useState('');
  const [newLender, setNewLender] = useState('');
  const [newRate, setNewRate] = useState('');
  const [newPayment, setNewPayment] = useState('');
  const [newTerm, setNewTerm] = useState('');
  const [newPaid, setNewPaid] = useState('');
  const [newBalance, setNewBalance] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const sorted = useMemo(() => sortByAvalanche(loans), [loans]);
  const totalBalance = totalLoanBalance(loans);

  const activeLoans = useMemo(
    () => sorted.filter(l => currentBalance(l) > 0),
    [sorted],
  );
  const totalMonthlyPayment = useMemo(
    () => activeLoans.reduce((sum, l) => sum + num(l.monthlyPayment), 0),
    [activeLoans],
  );
  const maxPayoffMonths = useMemo(
    () => (activeLoans.length === 0 ? 0 : Math.max(...activeLoans.map(loanPayoffMonths))),
    [activeLoans],
  );

  const highestRateLoan = activeLoans[0];

  const previewBalance = remainingBalance(
    parseFloat(newPayment),
    parseFloat(newRate),
    parseFloat(newTerm),
    parseFloat(newPaid) || 0,
  );

  const heroSubtitle = useMemo(() => {
    if (totalBalance <= 0) return 'All debts cleared';
    if (!Number.isFinite(maxPayoffMonths)) return `${fmtEur(totalMonthlyPayment)}/mo`;
    return `${fmtEur(totalMonthlyPayment)}/mo · debt-free ${addMonthsLabel(maxPayoffMonths)}`;
  }, [totalBalance, totalMonthlyPayment, maxPayoffMonths]);

  const persistLoans = async (updated: Loan[]) => {
    setLoans(updated);
    if (onSync) await onSync({ loans: updated });
  };

  const handleToggleExtraPay = (loanId: string) => {
    setPayError(null);
    setPayAmt('');
    setPayId(prev => (prev === loanId ? null : loanId));
  };

  const handleExtraPayment = async (loan: Loan) => {
    const amount = parseFloat(payAmt);
    if (!Number.isFinite(amount) || amount <= 0) {
      setPayError('Enter a payment amount greater than 0.');
      return;
    }

    const owed = currentBalance(loan);
    const nextBalance = Math.max(0, owed - amount);
    const updatedLoan: Loan = isScheduledLoan(loan)
      ? nextBalance <= 0
        ? { ...loan, balance: 0, installmentsPaid: Math.floor(num(loan.termMonths)) }
        : { ...loan, balance: nextBalance, termMonths: undefined, installmentsPaid: undefined }
      : { ...loan, balance: nextBalance };

    const updated = loans.map(l => (l.id === loan.id ? updatedLoan : l));
    setPayError(null);
    setPayId(null);
    setPayAmt('');
    await persistLoans(updated);
  };

  const handleLogInstallment = async (loan: Loan) => {
    if (!isScheduledLoan(loan)) return;
    const term = Math.floor(num(loan.termMonths));
    const nextPaid = Math.min(term, Math.floor(num(loan.installmentsPaid)) + 1);
    const nextBalance = remainingBalance(loan.monthlyPayment, loan.interestRate, term, nextPaid) ?? 0;
    const updated = loans.map(l =>
      l.id === loan.id ? { ...l, installmentsPaid: nextPaid, balance: nextBalance } : l,
    );
    await persistLoans(updated);
  };

  const handleDelete = async (id: string) => {
    const updated = loans.filter(l => l.id !== id);
    if (payId === id) {
      setPayId(null);
      setPayAmt('');
      setPayError(null);
    }
    await persistLoans(updated);
  };

  const handleAddLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = newName.trim();
    const rate = parseFloat(newRate);
    const payment = parseFloat(newPayment);

    if (!trimmedName) {
      setFormError('Give the loan a name.');
      return;
    }
    if (!Number.isFinite(rate) || rate < 0) {
      setFormError('Enter the annual interest rate (0 is fine for an interest-free loan).');
      return;
    }
    if (!Number.isFinite(payment) || payment <= 0) {
      setFormError('Enter the monthly payment.');
      return;
    }

    let loan: Loan;
    if (mode === 'schedule') {
      const term = parseFloat(newTerm);
      const paid = newPaid.trim() === '' ? 0 : parseFloat(newPaid);
      if (!Number.isFinite(term) || term <= 0) {
        setFormError('Enter the total number of months.');
        return;
      }
      if (!Number.isFinite(paid) || paid < 0 || paid > term) {
        setFormError(`Installments paid must be between 0 and ${term}.`);
        return;
      }
      const derived = remainingBalance(payment, rate, term, paid);
      if (derived === null) {
        setFormError('Those numbers do not describe a loan that can be calculated.');
        return;
      }
      loan = {
        id: newId(),
        name: trimmedName,
        balance: derived,
        interestRate: rate,
        monthlyPayment: payment,
        termMonths: term,
        installmentsPaid: paid,
        lender: newLender.trim() || undefined,
      };
    } else {
      const bal = parseFloat(newBalance);
      if (!Number.isFinite(bal) || bal <= 0) {
        setFormError('Enter the current loan balance.');
        return;
      }
      loan = {
        id: newId(),
        name: trimmedName,
        balance: bal,
        interestRate: rate,
        monthlyPayment: payment,
        lender: newLender.trim() || undefined,
      };
    }

    setFormError(null);
    setNewName('');
    setNewLender('');
    setNewRate('');
    setNewPayment('');
    setNewTerm('');
    setNewPaid('');
    setNewBalance('');
    setAddOpen(false);
    await persistLoans([...loans, loan]);
  };

  return (
    <section data-screen-label="Debts" className="flex flex-col gap-8">
      <div className="flex flex-col gap-3">
        <span className="text-[13px] text-[#71717A]">Total debt</span>
        <div
          data-testid="debts-total-hero"
          className="text-[48px] font-medium tracking-[-0.045em] leading-none tabular-nums text-[#0B0B0C]"
        >
          {fmtEur(totalBalance)}
        </div>
        <span className="text-[13px] text-[#71717A] tabular-nums">{heroSubtitle}</span>
      </div>

      {sorted.length > 0 && (
        <div className="flex flex-col gap-3">
          {sorted.map(loan => {
            const bal = currentBalance(loan);
            const scheduled = isScheduledLoan(loan);
            const paidPct = scheduled
              ? Math.min(100, Math.max(0, Math.round((num(loan.installmentsPaid) / num(loan.termMonths)) * 100)))
              : bal <= 0
                ? 100
                : 0;
            const monthsLeft = loanPayoffMonths(loan);
            const payoffText =
              bal <= 0
                ? 'PAID OFF'
                : Number.isFinite(monthsLeft)
                  ? `CLEAR ${addMonthsLabel(monthsLeft).toUpperCase()}`
                  : 'PAYMENT TOO LOW';
            const isPayOpen = payId === loan.id;

            return (
              <div
                key={loan.id}
                data-testid="loan-row"
                className="bg-white border border-[#EAEAE7] rounded-[14px] p-5 flex flex-col gap-4"
              >
                <div className="flex justify-between items-start gap-3">
                  <div className="flex flex-col gap-0.5 min-w-0">
                    <span className="text-[15px] font-medium text-[#0B0B0C] truncate">
                      {loan.name}
                    </span>
                    <span className="text-[12px] text-[#A1A1AA] tabular-nums">
                      {loan.lender ? `${loan.lender} · ` : ''}
                      {num(loan.interestRate)}% APR
                    </span>
                  </div>
                  <span className="text-[20px] font-medium tracking-[-0.02em] tabular-nums text-[#0B0B0C] flex-none">
                    {fmtEur(bal)}
                  </span>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="h-1 bg-[#F0F0ED] rounded-[2px] overflow-hidden">
                    <div
                      className="h-full bg-[#0B0B0C] rounded-[2px] transition-[width] duration-300"
                      style={{ width: `${paidPct}%` }}
                    />
                  </div>
                  <div className="flex justify-between font-mono text-[11px] text-[#71717A] tabular-nums">
                    <span>{paidPct}% PAID</span>
                    <span>{payoffText}</span>
                  </div>
                </div>

                <div className="flex justify-between items-center pt-3 border-t border-[#F0F0ED] gap-2">
                  <span className="text-[13px] text-[#71717A] tabular-nums">
                    {fmtEur(loan.monthlyPayment)}/mo
                  </span>
                  <div className="flex items-center gap-2">
                    {scheduled && bal > 0 && (
                      <button
                        type="button"
                        onClick={() => handleLogInstallment(loan)}
                        className="rounded-full border border-[#E4E4E0] bg-white px-3 py-1.5 text-xs font-medium text-[#0B0B0C] hover:bg-[#F5F5F3] transition-colors cursor-pointer"
                      >
                        Log payment
                      </button>
                    )}
                    {bal > 0 && (
                      <button
                        type="button"
                        onClick={() => handleToggleExtraPay(loan.id)}
                        className="rounded-full border border-[#E4E4E0] bg-white px-3.5 py-1.5 text-xs font-medium text-[#0B0B0C] hover:bg-[#F5F5F3] transition-colors cursor-pointer"
                      >
                        {isPayOpen ? 'Cancel' : 'Extra payment'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDelete(loan.id)}
                      aria-label={`Delete ${loan.name}`}
                      className="p-1.5 rounded-full text-[#A1A1AA] hover:text-[#DC2626] hover:bg-[#F5F5F3] transition-colors cursor-pointer"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>

                {isPayOpen && (
                  <div className="flex flex-col gap-2">
                    <div className="flex gap-2">
                      <input
                        type="number"
                        min="0"
                        step="any"
                        placeholder="Amount"
                        aria-label={`Extra payment for ${loan.name}`}
                        value={payAmt}
                        onChange={e => setPayAmt(e.target.value)}
                        className="flex-1 min-w-0 h-11 border border-[#E4E4E0] rounded-[10px] px-3 text-[15px] bg-[#FAFAF9] text-[#0B0B0C] tabular-nums outline-none focus:border-[#0B0B0C]"
                      />
                      <button
                        type="button"
                        onClick={() => handleExtraPayment(loan)}
                        className="h-11 border-0 bg-[#0B0B0C] text-[#FAFAF9] rounded-[10px] px-[18px] text-[13px] font-medium hover:bg-[#27272A] transition-colors cursor-pointer"
                      >
                        Pay
                      </button>
                    </div>
                    <FormError>{payError}</FormError>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      <p className="m-0 text-[13px] leading-relaxed text-[#71717A]">
        {highestRateLoan
          ? `${highestRateLoan.name} has the highest rate at ${num(highestRateLoan.interestRate)}%. Extra payments there save the most interest.`
          : 'All debts cleared.'}
      </p>

      <div className="flex flex-col gap-3">
        <button
          type="button"
          onClick={() => {
            setFormError(null);
            setAddOpen(prev => !prev);
          }}
          className="inline-flex items-center gap-1.5 self-start rounded-full border border-[#E4E4E0] bg-white px-4 py-2 text-xs font-medium text-[#0B0B0C] hover:bg-[#F5F5F3] transition-colors cursor-pointer"
        >
          {addOpen ? <X size={14} /> : <Plus size={14} />}
          {addOpen ? 'Cancel' : 'Add loan'}
        </button>

        {addOpen && (
          <form
            onSubmit={handleAddLoan}
            noValidate
            className="bg-white border border-[#EAEAE7] rounded-[14px] p-5 flex flex-col gap-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] text-[#0B0B0C]">
                New loan
              </h2>
              <div
                role="group"
                aria-label="Loan entry mode"
                className="inline-flex gap-0.5 bg-[#F0F0ED] rounded-[10px] p-[3px]"
              >
                <button
                  type="button"
                  aria-pressed={mode === 'schedule'}
                  onClick={() => {
                    setMode('schedule');
                    setFormError(null);
                  }}
                  className={`border-0 rounded-[7px] px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
                    mode === 'schedule'
                      ? 'bg-white text-[#0B0B0C] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                      : 'bg-transparent text-[#71717A]'
                  }`}
                >
                  Schedule
                </button>
                <button
                  type="button"
                  aria-pressed={mode === 'balance'}
                  onClick={() => {
                    setMode('balance');
                    setFormError(null);
                  }}
                  className={`border-0 rounded-[7px] px-2.5 py-1 text-xs font-medium cursor-pointer transition-colors ${
                    mode === 'balance'
                      ? 'bg-white text-[#0B0B0C] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                      : 'bg-transparent text-[#71717A]'
                  }`}
                >
                  Balance
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor="loan-name" className="text-[12px] text-[#71717A]">
                  Name
                </label>
                <input
                  id="loan-name"
                  type="text"
                  value={newName}
                  onChange={e => setNewName(e.target.value)}
                  placeholder="e.g. Car Loan"
                  className="h-11 border border-[#E4E4E0] rounded-[10px] px-3 text-[14px] bg-[#FAFAF9] text-[#0B0B0C] outline-none focus:border-[#0B0B0C]"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="loan-lender" className="text-[12px] text-[#71717A]">
                  Lender
                </label>
                <input
                  id="loan-lender"
                  type="text"
                  value={newLender}
                  onChange={e => setNewLender(e.target.value)}
                  placeholder="Optional"
                  className="h-11 border border-[#E4E4E0] rounded-[10px] px-3 text-[14px] bg-[#FAFAF9] text-[#0B0B0C] outline-none focus:border-[#0B0B0C]"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="loan-payment" className="text-[12px] text-[#71717A]">
                  Monthly payment (€)
                </label>
                <input
                  id="loan-payment"
                  type="number"
                  min="0"
                  step="any"
                  value={newPayment}
                  onChange={e => setNewPayment(e.target.value)}
                  placeholder="250"
                  className="h-11 border border-[#E4E4E0] rounded-[10px] px-3 text-[14px] tabular-nums bg-[#FAFAF9] text-[#0B0B0C] outline-none focus:border-[#0B0B0C]"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor="loan-rate" className="text-[12px] text-[#71717A]">
                  APR %
                </label>
                <input
                  id="loan-rate"
                  type="number"
                  min="0"
                  step="any"
                  value={newRate}
                  onChange={e => setNewRate(e.target.value)}
                  placeholder="5.0"
                  className="h-11 border border-[#E4E4E0] rounded-[10px] px-3 text-[14px] tabular-nums bg-[#FAFAF9] text-[#0B0B0C] outline-none focus:border-[#0B0B0C]"
                />
              </div>

              {mode === 'schedule' ? (
                <>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="loan-term" className="text-[12px] text-[#71717A]">
                      Term (months)
                    </label>
                    <input
                      id="loan-term"
                      type="number"
                      min="1"
                      value={newTerm}
                      onChange={e => setNewTerm(e.target.value)}
                      placeholder="60"
                      className="h-11 border border-[#E4E4E0] rounded-[10px] px-3 text-[14px] tabular-nums bg-[#FAFAF9] text-[#0B0B0C] outline-none focus:border-[#0B0B0C]"
                    />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label htmlFor="loan-paid" className="text-[12px] text-[#71717A]">
                      Installments paid
                    </label>
                    <input
                      id="loan-paid"
                      type="number"
                      min="0"
                      value={newPaid}
                      onChange={e => setNewPaid(e.target.value)}
                      placeholder="0"
                      className="h-11 border border-[#E4E4E0] rounded-[10px] px-3 text-[14px] tabular-nums bg-[#FAFAF9] text-[#0B0B0C] outline-none focus:border-[#0B0B0C]"
                    />
                  </div>
                </>
              ) : (
                <div className="flex flex-col gap-1 sm:col-span-2">
                  <label htmlFor="loan-balance" className="text-[12px] text-[#71717A]">
                    Balance (€)
                  </label>
                  <input
                    id="loan-balance"
                    type="number"
                    min="0"
                    step="any"
                    value={newBalance}
                    onChange={e => setNewBalance(e.target.value)}
                    placeholder="10000"
                    className="h-11 border border-[#E4E4E0] rounded-[10px] px-3 text-[14px] tabular-nums bg-[#FAFAF9] text-[#0B0B0C] outline-none focus:border-[#0B0B0C]"
                  />
                </div>
              )}
            </div>

            {mode === 'schedule' && (
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[10px] bg-[#F5F5F3]">
                <span className="text-[12px] text-[#71717A]">
                  Outstanding balance
                </span>
                <span className="text-[15px] font-medium tabular-nums text-[#0B0B0C]">
                  {previewBalance === null ? '—' : fmtEur(previewBalance)}
                </span>
              </div>
            )}

            <FormError>{formError}</FormError>

            <button
              type="submit"
              className="h-11 w-full border-0 bg-[#0B0B0C] text-[#FAFAF9] rounded-[10px] text-[13px] font-medium hover:bg-[#27272A] transition-colors cursor-pointer"
            >
              Save loan
            </button>
          </form>
        )}
      </div>
    </section>
  );
};
