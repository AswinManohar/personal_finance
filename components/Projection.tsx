import React, { useMemo, useState } from 'react';
import { Expense, IncomeState, Loan, NetWorthState } from '../types';
import { localYmd } from '../utils/expenseDate';
import { currentBalance, monthlyAmount, num } from '../utils/finance';

export interface ProjectionProps {
  expenses: Expense[];
  income: IncomeState;
  setIncome: React.Dispatch<React.SetStateAction<IncomeState>>;
  netWorthData: NetWorthState;
  setNetWorthData: React.Dispatch<React.SetStateAction<NetWorthState>>;
  loans: Loan[];
  onSync?: (overrides?: Record<string, unknown>) => Promise<void>;
}

export type HorizonYears = 1 | 2 | 3 | 5;

const HORIZONS: readonly HorizonYears[] = [1, 2, 3, 5];

const MILESTONES: readonly [number, string][] = [
  [6, '6 months'],
  [12, '1 year'],
  [24, '2 years'],
  [36, '3 years'],
  [60, '5 years'],
];

const fmtEur = (n: number): string => {
  const v = num(n);
  return (v < 0 ? '−€' : '€') + Math.abs(v).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  });
};

const monthsFromNowLabel = (months: number, now: Date = new Date()): string => {
  const d = new Date(now.getFullYear(), now.getMonth() + months, 1);
  return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }).toUpperCase();
};

const buildSvgPath = (
  vals: readonly number[],
  width: number,
  height: number,
  lo: number,
  hi: number,
): { line: string; area: string } => {
  const n = vals.length;
  if (n < 2) return { line: '', area: '' };
  const rng = hi - lo || 1;
  const pts = vals.map((v, i) => [
    (i / (n - 1)) * width,
    height - 4 - ((v - lo) / rng) * (height - 12),
  ] as const);
  const line = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`)
    .join(' ');
  return { line, area: `${line} L${width} ${height} L0 ${height} Z` };
};

export const computeAutoMonthlySpend = (
  expenses: readonly Expense[],
  now: Date = new Date(),
): number => {
  const hiYmd = localYmd(now);
  const loDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
  const loYmd = localYmd(loDate);

  let recurringMonthly = 0;
  let variable30 = 0;

  for (const e of expenses) {
    if (e.isRecurring) {
      recurringMonthly += monthlyAmount(e);
    } else if (typeof e.date === 'string' && e.date >= loYmd && e.date <= hiYmd) {
      variable30 += num(e.amount);
    }
  }

  return Math.round(recurringMonthly + variable30);
};

export interface CashSimulationParams {
  months: number;
  startingCash: number;
  monthlyIncome: number;
  monthlySpending: number;
  annualRatePercent: number;
  withInterest: boolean;
  loans: readonly Loan[];
}

export const simulateCashProjection = (params: CashSimulationParams): number[] => {
  const r = params.withInterest ? num(params.annualRatePercent) / 1200 : 0;
  let cash = num(params.startingCash);
  const activeLoans = params.loans.map(l => ({
    balance: currentBalance(l),
    payment: num(l.monthlyPayment),
    rate: num(l.interestRate),
  }));

  const out: number[] = [cash];
  for (let m = 1; m <= params.months; m++) {
    let debtPayment = 0;
    for (const loan of activeLoans) {
      if (loan.balance > 0 && loan.payment > 0) {
        const accrued = loan.balance * (1 + loan.rate / 1200);
        const pay = Math.min(loan.payment, accrued);
        loan.balance = Math.max(0, accrued - pay);
        debtPayment += pay;
      }
    }
    const interest = cash > 0 ? cash * r : 0;
    cash = cash + interest + num(params.monthlyIncome) - num(params.monthlySpending) - debtPayment;
    out.push(cash);
  }
  return out;
};

export const Projection: React.FC<ProjectionProps> = ({
  expenses,
  income,
  setIncome,
  netWorthData,
  setNetWorthData,
  loans,
  onSync,
}) => {
  const [horizon, setHorizon] = useState<HorizonYears>(2);
  const [rate, setRate] = useState<number>(2.5);
  const [cashDraft, setCashDraft] = useState<string | null>(null);
  const [incomeDraft, setIncomeDraft] = useState<string | null>(null);
  const [spendDraft, setSpendDraft] = useState<string | null>(null);

  const autoSpend = useMemo(() => computeAutoMonthlySpend(expenses), [expenses]);
  const propCash = num(netWorthData.accumulatedSavings);
  const propIncome = num(income.salaryMe) + num(income.salaryPartner);

  const cashToday = cashDraft === null
    ? propCash
    : cashDraft.trim() === ''
      ? 0
      : Math.max(0, num(parseFloat(cashDraft)));

  const monthlyIncome = incomeDraft === null
    ? propIncome
    : incomeDraft.trim() === ''
      ? 0
      : Math.max(0, num(parseFloat(incomeDraft)));

  const hasCustomSpend = spendDraft !== null && spendDraft.trim() !== '';
  const monthlySpending = hasCustomSpend
    ? Math.max(0, num(parseFloat(spendDraft)))
    : autoSpend;

  const debtPayToday = useMemo(
    () => loans.filter(l => currentBalance(l) > 0).reduce((s, l) => s + num(l.monthlyPayment), 0),
    [loans],
  );

  const simWithInterest = useMemo(
    () =>
      simulateCashProjection({
        months: 60,
        startingCash: cashToday,
        monthlyIncome,
        monthlySpending,
        annualRatePercent: rate,
        withInterest: true,
        loans,
      }),
    [cashToday, monthlyIncome, monthlySpending, rate, loans],
  );

  const simCashOnly = useMemo(
    () =>
      simulateCashProjection({
        months: 60,
        startingCash: cashToday,
        monthlyIncome,
        monthlySpending,
        annualRatePercent: 0,
        withInterest: false,
        loans,
      }),
    [cashToday, monthlyIncome, monthlySpending, loans],
  );

  const horizonMonths = horizon * 12;
  const horizonLabel = horizon === 1 ? '1 year' : `${horizon} years`;
  const projectedEnd = simWithInterest[horizonMonths] ?? cashToday;
  const projectedGain = projectedEnd - cashToday;
  const monthlySaveToday = monthlyIncome - monthlySpending - debtPayToday;

  const { withInterestPath, cashOnlyPath } = useMemo(() => {
    const shown = simWithInterest.slice(0, horizonMonths + 1);
    const shownBase = simCashOnly.slice(0, horizonMonths + 1);
    const lo = Math.min(0, ...shown, ...shownBase);
    const rawHi = Math.max(...shown, ...shownBase);
    const hi = rawHi === lo ? lo + 100 : rawHi;
    return {
      withInterestPath: buildSvgPath(shown, 350, 160, lo, hi),
      cashOnlyPath: buildSvgPath(shownBase, 350, 160, lo, hi),
    };
  }, [simWithInterest, simCashOnly, horizonMonths]);

  const midLabel = useMemo(() => monthsFromNowLabel(horizonMonths / 2), [horizonMonths]);
  const endLabel = useMemo(() => monthsFromNowLabel(horizonMonths), [horizonMonths]);

  const handleCashChange = (raw: string) => {
    setCashDraft(raw);
    const parsed = raw.trim() === '' ? 0 : parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    setNetWorthData(prev => ({ ...prev, accumulatedSavings: parsed }));
  };

  const handleCashBlur = () => {
    if (cashDraft === null) return;
    const parsed = cashDraft.trim() === '' ? 0 : parseFloat(cashDraft);
    const nextVal = Number.isFinite(parsed) && parsed >= 0 ? parsed : propCash;
    setCashDraft(null);
    const nextState: NetWorthState = { ...netWorthData, accumulatedSavings: nextVal };
    setNetWorthData(nextState);
    if (onSync) void onSync({ netWorthData: nextState });
  };

  const buildNextIncome = (total: number): IncomeState => {
    const partner = num(income.salaryPartner);
    if (partner <= 0) return { salaryMe: total, salaryPartner: 0 };
    if (total >= partner) return { salaryMe: total - partner, salaryPartner: partner };
    return { salaryMe: 0, salaryPartner: total };
  };

  const handleIncomeChange = (raw: string) => {
    setIncomeDraft(raw);
    const parsed = raw.trim() === '' ? 0 : parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return;
    setIncome(buildNextIncome(parsed));
  };

  const handleIncomeBlur = () => {
    if (incomeDraft === null) return;
    const parsed = incomeDraft.trim() === '' ? 0 : parseFloat(incomeDraft);
    const nextTotal = Number.isFinite(parsed) && parsed >= 0 ? parsed : propIncome;
    setIncomeDraft(null);
    const nextIncome = buildNextIncome(nextTotal);
    setIncome(nextIncome);
    if (onSync) void onSync({ income: nextIncome });
  };

  const handleSpendChange = (raw: string) => {
    setSpendDraft(raw);
  };

  const handleSpendBlur = () => {
    if (spendDraft !== null && spendDraft.trim() === '') {
      setSpendDraft(null);
    }
  };

  return (
    <section data-screen-label="Projection" className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <span className="text-[13px] text-[#71717A]">Projected cash in {horizonLabel}</span>
        <div
          data-testid="projection-hero"
          className="text-[48px] font-medium tracking-[-0.045em] leading-none tabular-nums text-[#0B0B0C]"
        >
          {fmtEur(projectedEnd)}
        </div>
        <span
          className={`text-[13px] tabular-nums ${
            projectedGain >= 0 ? 'text-[#1F8A4C]' : 'text-[#DC2626]'
          }`}
        >
          {projectedGain >= 0 ? `+${fmtEur(projectedGain)}` : fmtEur(projectedGain)} from today
        </span>

        <div
          role="group"
          aria-label="Projection horizon"
          className="inline-flex gap-0.5 bg-[#F0F0ED] rounded-[10px] p-[3px] self-start"
        >
          {HORIZONS.map(y => {
            const active = horizon === y;
            return (
              <button
                key={y}
                type="button"
                aria-pressed={active}
                onClick={() => setHorizon(y)}
                className={`border-0 rounded-[7px] px-3 py-1.5 text-xs font-medium cursor-pointer transition-colors ${
                  active
                    ? 'bg-white text-[#0B0B0C] shadow-[0_1px_2px_rgba(0,0,0,0.08)]'
                    : 'bg-transparent text-[#71717A]'
                }`}
              >
                {y}Y
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <svg
          viewBox="0 0 350 160"
          width="100%"
          height="160"
          preserveAspectRatio="none"
          role="img"
          aria-label={`Projected cash over ${horizonLabel}`}
          className="block overflow-visible"
        >
          <line x1="0" y1="159.5" x2="350" y2="159.5" stroke="#EAEAE7" />
          <path d={withInterestPath.area} fill="#0B0B0C" fillOpacity="0.05" />
          <path
            d={cashOnlyPath.line}
            fill="none"
            stroke="#A1A1AA"
            strokeWidth="1"
            strokeDasharray="3 3"
            vectorEffect="non-scaling-stroke"
          />
          <path
            d={withInterestPath.line}
            fill="none"
            stroke="#0B0B0C"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <div className="flex justify-between font-mono text-[10px] text-[#A1A1AA]">
          <span>NOW</span>
          <span>{midLabel}</span>
          <span>{endLabel}</span>
        </div>
        <div className="flex gap-4 text-xs text-[#71717A] mt-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-[1.5px] bg-[#0B0B0C]" />
            With interest
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-0 border-t border-dashed border-[#A1A1AA]" />
            Cash only
          </span>
        </div>
      </div>

      <div className="flex flex-col border-t border-[#EAEAE7]">
        {MILESTONES.map(([months, label]) => {
          const isCurrentHorizon = months === horizonMonths;
          return (
            <div
              key={months}
              data-testid={`milestone-${months}`}
              className={`flex justify-between items-center py-3 border-b border-[#EAEAE7] ${
                isCurrentHorizon ? 'font-medium text-[#0B0B0C]' : 'text-[#71717A]'
              }`}
            >
              <span className="text-[14px]">{label}</span>
              <span className="text-[14px] tabular-nums">{fmtEur(simWithInterest[months] ?? cashToday)}</span>
            </div>
          );
        })}
      </div>

      <div className="flex flex-col gap-3">
        <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] text-[#0B0B0C] whitespace-nowrap">
          Assumptions
        </h2>

        <div className="bg-white border border-[#EAEAE7] rounded-[14px] px-4 py-1">
          <label
            htmlFor="proj-cash"
            className="flex justify-between items-center py-2.5 border-b border-[#F0F0ED]"
          >
            <span className="text-[14px] text-[#0B0B0C]">Cash today</span>
            <input
              id="proj-cash"
              type="number"
              min="0"
              step="any"
              value={cashDraft ?? String(Math.round(propCash))}
              onChange={e => handleCashChange(e.target.value)}
              onBlur={handleCashBlur}
              className="w-[110px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
            />
          </label>

          <label
            htmlFor="proj-income"
            className="flex justify-between items-center py-2.5 border-b border-[#F0F0ED]"
          >
            <span className="text-[14px] text-[#0B0B0C]">Monthly income</span>
            <input
              id="proj-income"
              type="number"
              min="0"
              step="any"
              value={incomeDraft ?? String(Math.round(propIncome))}
              onChange={e => handleIncomeChange(e.target.value)}
              onBlur={handleIncomeBlur}
              className="w-[110px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
            />
          </label>

          <label
            htmlFor="proj-spend"
            className="flex justify-between items-center py-2.5 border-b border-[#F0F0ED]"
          >
            <div className="flex flex-col gap-0.5">
              <span className="text-[14px] text-[#0B0B0C]">Monthly spending</span>
              <span className="text-[12px] text-[#A1A1AA]">
                {hasCustomSpend ? 'Custom' : 'From Expenses'}
              </span>
            </div>
            <input
              id="proj-spend"
              type="number"
              min="0"
              step="any"
              value={spendDraft ?? String(autoSpend)}
              onChange={e => handleSpendChange(e.target.value)}
              onBlur={handleSpendBlur}
              className="w-[110px] h-8 border-0 bg-[#F5F5F3] rounded-[8px] px-2.5 text-right text-[14px] tabular-nums text-[#0B0B0C] outline-none focus:ring-1 focus:ring-[#0B0B0C]"
            />
          </label>

          <div className="flex justify-between items-center py-3.5 border-b border-[#F0F0ED]">
            <div className="flex flex-col gap-0.5">
              <span className="text-[14px] text-[#0B0B0C]">Debt payments</span>
              <span className="text-[12px] text-[#A1A1AA]">Stop as each loan clears</span>
            </div>
            <span className="text-[14px] tabular-nums text-[#0B0B0C] pr-2.5">
              {fmtEur(debtPayToday)}
            </span>
          </div>

          <div className="flex flex-col gap-2.5 py-3.5">
            <div className="flex justify-between">
              <label htmlFor="proj-rate" className="text-[14px] text-[#0B0B0C]">
                Savings interest
              </label>
              <span className="text-[14px] tabular-nums text-[#0B0B0C]">
                {rate.toFixed(2)}% APY
              </span>
            </div>
            <input
              id="proj-rate"
              type="range"
              min="0"
              max="6"
              step="0.25"
              value={rate}
              onChange={e => setRate(parseFloat(e.target.value))}
              className="w-full m-0 accent-[#0B0B0C]"
            />
          </div>
        </div>

        <span className="text-xs text-[#A1A1AA] tabular-nums">
          Saving {fmtEur(monthlySaveToday)}/mo today
        </span>
      </div>
    </section>
  );
};
