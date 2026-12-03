import React, { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Plus, RotateCcw, Trash2, X } from 'lucide-react';
import {
  Expense,
  ExpenseCategory,
  ExpenseOwner,
  IncomeState,
  IncomingEntry,
  RecurringFrequency,
} from '../types';
import { ChipGroup, FormError, Pill, Select } from './ui';
import { newId } from '../utils/id';
import { inRange, localYmd, monthBounds, todayYmd } from '../utils/expenseDate';
import {
  incomingInMonth,
  monthlyAmount,
  monthlyIncomingTotal,
  monthlySavingsFromUnspent,
  num,
} from '../utils/finance';
import {
  categoryTotals,
  monthlyTotal,
  oneOffExpenses,
  recurringBills,
  recurringSublabel,
  subscriptionExpenses,
  withinSpan,
  type TimeSpan,
} from '../utils/expenseSummary';
import { AdvanziaInbox } from './AdvanziaInbox';
import { HouseholdGmailInbox } from './HouseholdGmailInbox';
import { SparkasseInbox } from './SparkasseInbox';
import { useToday } from './useToday';

interface ExpensesProps {
  expenses: Expense[];
  setExpenses: React.Dispatch<React.SetStateAction<Expense[]>>;
  income: IncomeState;
  setIncome: React.Dispatch<React.SetStateAction<IncomeState>>;
  onSync?: (overrides?: any) => Promise<void>;
  /** Records an explicit deletion and returns the resulting tombstone log. */
  onExpenseDeleted?: (id: string) => string[];
  /** Lifts a tombstone when a deletion is undone; returns the resulting log. */
  onExpenseRestored?: (id: string) => string[];
  /** Capture key from a notification tap, routed down from App's deep-link handler. */
  captureFocusKey?: string | null;
  onCaptureFocusHandled?: () => void;
}

const CATEGORY_HEX: Record<ExpenseCategory, string> = {
  [ExpenseCategory.HOUSING]: '#0B0B0C',
  [ExpenseCategory.FOOD]: '#6E56CF',
  [ExpenseCategory.TRANSPORT]: '#2F9E6E',
  [ExpenseCategory.UTILITIES]: '#E07B39',
  [ExpenseCategory.ENTERTAINMENT]: '#D6457A',
  [ExpenseCategory.OTHER]: '#B4B4B0',
};

const SPAN_LABEL: Record<TimeSpan, string> = {
  '7d': 'last 7 days',
  '30d': 'last 30 days',
  '90d': 'last 90 days',
  all: 'all time',
};

const SPAN_OPTIONS: { value: TimeSpan; label: string }[] = [
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
  { value: '90d', label: '90D' },
  { value: 'all', label: 'All' },
];

type OwnerFilter = 'all' | ExpenseOwner;
type LogEntryType = 'expense' | 'incoming';

const ENTRY_TYPE_OPTIONS: { value: LogEntryType; label: string }[] = [
  { value: 'expense', label: 'Expense' },
  { value: 'incoming', label: 'Incoming' },
];

const OWNER_OPTIONS: { value: ExpenseOwner; label: string }[] = [
  { value: 'me', label: 'Me' },
  { value: 'partner', label: 'Partner' },
];

const OWNER_FILTER_OPTIONS: { value: OwnerFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'me', label: 'Me' },
  { value: 'partner', label: 'Partner' },
];

const matchesOwner = (expense: Expense, filter: OwnerFilter): boolean =>
  filter === 'all' ? true : (expense.owner ?? 'me') === filter;

const formatEuro = (amount: number): string =>
  `€${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const byDateDesc = (a: { date: string }, b: { date: string }): number =>
  a.date < b.date ? 1 : a.date > b.date ? -1 : 0;

const RecurringRow: React.FC<{
  expense: Expense;
  divider: boolean;
  onDelete: (id: string) => void;
}> = ({ expense, divider, onDelete }) => (
  <div
    data-testid="recurring-row"
    className={`flex items-center justify-between gap-3 py-3 group ${
      divider ? 'border-t border-[#F0F0ED]' : ''
    }`}
  >
    <div className="flex flex-col gap-0.5 min-w-0">
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="text-[14px] text-[#0B0B0C] truncate">{expense.name}</span>
        {expense.isEssential && <Pill tone="positive">Essential</Pill>}
        {expense.owner === 'partner' && <Pill tone="tertiary">Partner</Pill>}
      </div>
      <span className="text-[12px] text-[#A1A1AA] truncate">
        {recurringSublabel(expense)}
      </span>
    </div>
    <div className="flex items-center gap-1 flex-none">
      <span className="text-[14px] text-[#0B0B0C] tabular-nums">
        {formatEuro(monthlyAmount(expense))}
      </span>
      <button
        type="button"
        onClick={() => onDelete(expense.id)}
        aria-label={`Delete ${expense.name}`}
        className="w-8 h-8 flex items-center justify-center rounded-lg text-[#A1A1AA] hover:text-[#DC2626] hover:bg-[rgba(220,38,38,0.06)] transition-colors md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 cursor-pointer"
      >
        <Trash2 size={14} aria-hidden="true" />
      </button>
    </div>
  </div>
);

const SwitchRow: React.FC<{
  label: string;
  checked: boolean;
  onToggle: () => void;
}> = ({ label, checked, onToggle }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={onToggle}
    className="flex items-center justify-between w-full py-3 border-b border-[#EAEAE7] bg-transparent text-left text-[14px] text-[#0B0B0C] cursor-pointer"
  >
    <span>{label}</span>
    <span
      aria-hidden="true"
      className={`w-10 h-6 rounded-full p-0.5 transition-colors flex items-center flex-none ${
        checked ? 'bg-[#0B0B0C]' : 'bg-[#E4E4E0]'
      }`}
    >
      <span
        className={`w-5 h-5 rounded-full bg-white shadow-[0_1px_2px_rgba(0,0,0,0.16)] transition-transform ${
          checked ? 'translate-x-4' : 'translate-x-0'
        }`}
      />
    </span>
  </button>
);

export const Expenses: React.FC<ExpensesProps> = ({
  expenses,
  setExpenses,
  income,
  setIncome,
  onSync,
  onExpenseDeleted,
  onExpenseRestored,
  captureFocusKey,
  onCaptureFocusHandled,
}) => {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [entryType, setEntryType] = useState<LogEntryType>('expense');
  const [editingSalaries, setEditingSalaries] = useState(false);
  const [salaryMeDraft, setSalaryMeDraft] = useState('');
  const [salaryPartnerDraft, setSalaryPartnerDraft] = useState('');
  const [newName, setNewName] = useState('');
  const [newAmount, setNewAmount] = useState('');
  const [newCategory, setNewCategory] = useState<ExpenseCategory>(ExpenseCategory.FOOD);
  const [newVendor, setNewVendor] = useState('');
  const [newSource, setNewSource] = useState('');
  const [newDate, setNewDate] = useState(() => todayYmd());
  const [newOwner, setNewOwner] = useState<ExpenseOwner>('me');
  const [newIsRecurring, setNewIsRecurring] = useState(false);
  const [newRecurringFrequency, setNewRecurringFrequency] =
    useState<RecurringFrequency>('monthly');
  const [newIsSubscription, setNewIsSubscription] = useState(false);
  const [newIsEssential, setNewIsEssential] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [timeSpan, setTimeSpan] = useState<TimeSpan>('30d');
  const [ownerFilter, setOwnerFilter] = useState<OwnerFilter>('all');
  const [selectedCategory, setSelectedCategory] = useState<ExpenseCategory | null>(null);
  const [undoable, setUndoable] = useState<{ kind: 'add' | 'delete'; expense: Expense } | null>(
    null,
  );

  const today = useToday();
  const todayStr = useMemo(() => localYmd(today), [today]);
  const yesterdayStr = useMemo(() => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    d.setDate(d.getDate() - 1);
    return localYmd(d);
  }, [today]);

  const openSheet = () => {
    setEntryType('expense');
    setFormError(null);
    setNewDate(todayYmd());
    setSheetOpen(true);
  };

  const closeSheet = () => {
    setFormError(null);
    setSheetOpen(false);
  };

  const handleToggleRecurring = () => {
    setNewIsRecurring(prev => {
      const next = !prev;
      if (!next) setNewIsSubscription(false);
      return next;
    });
  };

  const handleToggleSubscription = () => {
    setNewIsSubscription(prev => {
      const next = !prev;
      if (next) setNewIsRecurring(true);
      return next;
    });
  };

  const handleAddIncoming = async (entry: IncomingEntry) => {
    const nextEntries = [entry, ...(income.entries ?? [])].sort(byDateDesc);
    const nextIncome: IncomeState = {
      salaryMe: num(income?.salaryMe),
      salaryPartner: num(income?.salaryPartner),
      entries: nextEntries,
    };
    setIncome(nextIncome);
    if (onSync) {
      await onSync({ income: nextIncome });
    }
  };

  const handleDeleteIncoming = async (id: string) => {
    const nextEntries = (income.entries ?? []).filter(entry => entry.id !== id);
    const nextIncome: IncomeState = {
      salaryMe: num(income?.salaryMe),
      salaryPartner: num(income?.salaryPartner),
      entries: nextEntries,
    };
    setIncome(nextIncome);
    if (onSync) {
      await onSync({ income: nextIncome });
    }
  };

  const handleAdd = async () => {
    const amount = parseFloat(newAmount);
    if (!newAmount || Number.isNaN(amount) || amount <= 0) {
      setFormError('Enter an amount greater than zero.');
      return;
    }
    if (!newName.trim()) {
      setFormError('Add a description so you can recognise this later.');
      return;
    }
    setFormError(null);

    if (entryType === 'incoming') {
      const entry: IncomingEntry = {
        id: newId(),
        name: newName.trim(),
        amount,
        date: newDate,
        ...(newSource.trim() ? { source: newSource.trim() } : {}),
        owner: newOwner,
      };
      setNewName('');
      setNewAmount('');
      setNewSource('');
      setNewDate(todayYmd());
      setNewOwner('me');
      setEntryType('expense');
      setSheetOpen(false);
      await handleAddIncoming(entry);
      return;
    }

    const newExpense: Expense = {
      id: newId(),
      name: newName.trim(),
      amount,
      category: newCategory,
      vendor: newVendor.trim() ? newVendor.trim() : undefined,
      date: newDate,
      isRecurring: newIsRecurring,
      recurringFrequency: newIsRecurring ? newRecurringFrequency : undefined,
      isSubscription: newIsRecurring ? newIsSubscription : undefined,
      isEssential: newIsEssential,
      owner: newOwner,
    };

    const updatedExpenses = [...expenses, newExpense].sort(byDateDesc);
    setExpenses(updatedExpenses);
    setUndoable({ kind: 'add', expense: newExpense });

    setNewName('');
    setNewAmount('');
    setNewVendor('');
    setNewDate(todayYmd());
    setNewOwner('me');
    setNewIsRecurring(false);
    setNewRecurringFrequency('monthly');
    setNewIsSubscription(false);
    setNewIsEssential(false);
    setSheetOpen(false);

    if (onSync) {
      await onSync({ expenses: updatedExpenses });
    }
  };

  const handleAddCaptured = async (expense: Expense) => {
    const updatedExpenses = [...expenses, expense].sort(byDateDesc);
    setExpenses(updatedExpenses);
    if (onSync) {
      await onSync({ expenses: updatedExpenses });
    }
  };

  const handleDelete = async (id: string) => {
    const removed = expenses.find(e => e.id === id);
    const updatedExpenses = expenses.filter(e => e.id !== id);
    const deletedExpenseIds = onExpenseDeleted ? onExpenseDeleted(id) : [id];
    setExpenses(updatedExpenses);
    if (removed) setUndoable({ kind: 'delete', expense: removed });
    if (onSync) {
      await onSync({ expenses: updatedExpenses, deletedExpenseIds });
    }
  };

  const handleUndo = async () => {
    if (!undoable) return;
    const { kind, expense } = undoable;
    setUndoable(null);

    if (kind === 'add') {
      await handleDelete(expense.id);
      setUndoable(null);
      return;
    }

    const updatedExpenses = [...expenses, expense].sort(byDateDesc);
    const deletedExpenseIds = onExpenseRestored ? onExpenseRestored(expense.id) : [];
    setExpenses(updatedExpenses);
    if (onSync) {
      await onSync({ expenses: updatedExpenses, deletedExpenseIds });
    }
  };

  const ownerScopedExpenses = useMemo(
    () => expenses.filter(e => matchesOwner(e, ownerFilter)),
    [expenses, ownerFilter],
  );

  const oneOff = useMemo(() => oneOffExpenses(ownerScopedExpenses), [ownerScopedExpenses]);

  const filteredExpenses = useMemo(
    () => withinSpan(oneOff, timeSpan, today),
    [oneOff, timeSpan, today],
  );

  const periodTotal = useMemo(
    () => filteredExpenses.reduce((sum, item) => sum + item.amount, 0),
    [filteredExpenses],
  );

  const chartData = useMemo(
    () => [...categoryTotals(filteredExpenses)].sort((a, b) => b.value - a.value),
    [filteredExpenses],
  );

  const txList = useMemo(
    () =>
      filteredExpenses
        .filter(e => !selectedCategory || e.category === selectedCategory)
        .sort(byDateDesc),
    [filteredExpenses, selectedCategory],
  );

  const recurringExpensesList = useMemo(
    () => recurringBills(ownerScopedExpenses),
    [ownerScopedExpenses],
  );
  const subscriptionsList = useMemo(
    () => subscriptionExpenses(ownerScopedExpenses),
    [ownerScopedExpenses],
  );

  const recurringMonthlyTotal = useMemo(
    () => monthlyTotal(recurringExpensesList),
    [recurringExpensesList],
  );
  const subscriptionsMonthlyTotal = useMemo(
    () => monthlyTotal(subscriptionsList),
    [subscriptionsList],
  );

  const salaryMe = num(income?.salaryMe);
  const salaryPartner = num(income?.salaryPartner);
  const totalHouseholdSalary = salaryMe + salaryPartner;

  const extraIncomingEntries = useMemo(() => {
    const { lo, hi } = monthBounds(today);
    return (income?.entries ?? [])
      .filter(
        entry =>
          inRange(entry.date, lo, hi) &&
          (ownerFilter === 'all' || (entry.owner ?? 'me') === ownerFilter),
      )
      .sort(byDateDesc);
  }, [income?.entries, today, ownerFilter]);

  const extraIncomingTotal = useMemo(
    () => incomingInMonth(income?.entries, today, ownerFilter),
    [income?.entries, today, ownerFilter],
  );

  const scopedIncomingCash = monthlyIncomingTotal(income, today, ownerFilter);

  const currentMonthOneOffTotal = useMemo(() => {
    const { lo, hi } = monthBounds(today);
    return oneOff
      .filter(e => inRange(e.date, lo, hi))
      .reduce((sum, e) => sum + num(e.amount), 0);
  }, [oneOff, today]);

  const currentMonthRecurringTotal = recurringMonthlyTotal + subscriptionsMonthlyTotal;
  const currentMonthSpentTotal = currentMonthOneOffTotal + currentMonthRecurringTotal;
  const {
    saved: autoSaved,
    over: overBy,
    savingsRatePct,
  } = monthlySavingsFromUnspent(scopedIncomingCash, currentMonthSpentTotal);
  const currentMonthPct =
    scopedIncomingCash > 0
      ? Math.min(100, Math.max(0, (currentMonthSpentTotal / scopedIncomingCash) * 100))
      : 0;
  const currentMonthName = today.toLocaleDateString('en-US', { month: 'long' });
  const currentMonthShort = today.toLocaleDateString('en-US', { month: 'short' });

  const openSalaryEditor = () => {
    setSalaryMeDraft(salaryMe > 0 ? String(salaryMe) : '');
    setSalaryPartnerDraft(salaryPartner > 0 ? String(salaryPartner) : '');
    setEditingSalaries(true);
  };

  const handleSaveSalaries = async () => {
    const parsedMe = parseFloat(salaryMeDraft.replace(',', '.'));
    const parsedPartner = parseFloat(salaryPartnerDraft.replace(',', '.'));
    const nextIncome: IncomeState = {
      salaryMe: Number.isFinite(parsedMe) && parsedMe >= 0 ? parsedMe : 0,
      salaryPartner: Number.isFinite(parsedPartner) && parsedPartner >= 0 ? parsedPartner : 0,
      ...(income.entries && income.entries.length > 0 ? { entries: income.entries } : {}),
    };
    setIncome(nextIncome);
    setEditingSalaries(false);
    if (onSync) {
      await onSync({ income: nextIncome });
    }
  };

  const draftSalaryMe = parseFloat(salaryMeDraft.replace(',', '.'));
  const draftSalaryPartner = parseFloat(salaryPartnerDraft.replace(',', '.'));
  const draftSalaryTotal =
    (Number.isFinite(draftSalaryMe) && draftSalaryMe >= 0 ? draftSalaryMe : 0) +
    (Number.isFinite(draftSalaryPartner) && draftSalaryPartner >= 0 ? draftSalaryPartner : 0);

  const formatTxDate = (dateStr: string): string => {
    if (dateStr === todayStr) return 'TODAY';
    if (dateStr === yesterdayStr) return 'YESTERDAY';
    return new Date(`${dateStr}T00:00:00`)
      .toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      .toUpperCase();
  };

  return (
    <section
      data-screen-label="Expenses"
      className="flex flex-col gap-8 pb-24 text-[#0B0B0C]"
    >
      <div className="flex flex-col gap-3 empty:hidden">
        {undoable && (
          <div className="flex items-center justify-between gap-3 rounded-[14px] bg-white border border-[#EAEAE7] px-4 py-2.5 shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
            <span className="text-[13px] text-[#71717A] min-w-0 truncate">
              {undoable.kind === 'add' ? 'Added' : 'Deleted'} “{undoable.expense.name}”
            </span>
            <button
              type="button"
              onClick={() => {
                void handleUndo();
              }}
              className="flex-none inline-flex items-center gap-1.5 h-8 px-3 rounded-[8px] bg-[#F0F0ED] text-[12px] font-medium text-[#0B0B0C] hover:bg-[#E4E4E0] transition-colors cursor-pointer"
            >
              <RotateCcw size={13} aria-hidden="true" />
              Undo
            </button>
          </div>
        )}

        <AdvanziaInbox
          onAddExpense={handleAddCaptured}
          focusKey={captureFocusKey}
          onFocusHandled={onCaptureFocusHandled}
        />
        <SparkasseInbox
          onAddExpense={handleAddCaptured}
          onAddIncoming={handleAddIncoming}
        />
        <HouseholdGmailInbox
          onAddExpense={handleAddCaptured}
          onAddIncoming={handleAddIncoming}
        />
      </div>

      <div className="flex flex-col gap-4">
        <span className="text-[13px] text-[#71717A]">
          Spent · {SPAN_LABEL[timeSpan]}
        </span>
        <div
          data-testid="hero-spent"
          className="text-[48px] font-medium tracking-[-0.045em] leading-none tabular-nums text-[#0B0B0C]"
        >
          {formatEuro(periodTotal)}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ChipGroup
            aria-label="Time span"
            value={timeSpan}
            onChange={setTimeSpan}
            options={SPAN_OPTIONS}
          />
          <ChipGroup
            aria-label="Filter by owner"
            value={ownerFilter}
            onChange={setOwnerFilter}
            options={OWNER_FILTER_OPTIONS}
          />
        </div>
      </div>

      <div
        data-testid="monthly-cashflow-card"
        className="bg-white border border-[#EAEAE7] rounded-[14px] p-4 flex flex-col gap-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-medium text-[#0B0B0C]">
            This month · {currentMonthName}
          </span>
          {editingSalaries ? (
            <button
              type="button"
              onClick={() => setEditingSalaries(false)}
              className="border-0 bg-transparent p-0 text-[12px] font-medium text-[#71717A] hover:text-[#0B0B0C] cursor-pointer"
            >
              Cancel
            </button>
          ) : (
            <button
              type="button"
              onClick={openSalaryEditor}
              className="border-0 bg-transparent p-0 text-[12px] font-medium text-[#0B0B0C] underline underline-offset-2 cursor-pointer"
            >
              {totalHouseholdSalary > 0 ? 'Edit salaries' : 'Set salaries'}
            </button>
          )}
        </div>

        {editingSalaries ? (
          <div className="flex flex-col gap-3 pt-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <label htmlFor="salary-me" className="flex flex-col gap-1">
                <span className="text-[11px] font-medium uppercase tracking-[0.04em] text-[#71717A]">
                  My salary (€/mo)
                </span>
                <input
                  id="salary-me"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  placeholder="0"
                  value={salaryMeDraft}
                  onChange={e => setSalaryMeDraft(e.target.value)}
                  className="h-10 w-full border border-[#E4E4E0] rounded-[10px] px-3 text-[14px] bg-[#FAFAF9] text-[#0B0B0C] tabular-nums outline-none focus:border-[#0B0B0C] focus:bg-white focus:ring-0"
                />
              </label>
              <label htmlFor="salary-partner" className="flex flex-col gap-1">
                <span className="text-[11px] font-medium uppercase tracking-[0.04em] text-[#71717A]">
                  Partner&apos;s salary (€/mo)
                </span>
                <input
                  id="salary-partner"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  placeholder="0"
                  value={salaryPartnerDraft}
                  onChange={e => setSalaryPartnerDraft(e.target.value)}
                  className="h-10 w-full border border-[#E4E4E0] rounded-[10px] px-3 text-[14px] bg-[#FAFAF9] text-[#0B0B0C] tabular-nums outline-none focus:border-[#0B0B0C] focus:bg-white focus:ring-0"
                />
              </label>
            </div>

            <div className="flex items-center justify-between text-[13px] pt-1 border-t border-[#F0F0ED]">
              <span className="text-[#71717A]">Monthly incoming cash</span>
              <span className="font-medium tabular-nums text-[#0B0B0C]">
                {formatEuro(draftSalaryTotal)}
              </span>
            </div>

            <button
              type="button"
              onClick={() => {
                void handleSaveSalaries();
              }}
              className="h-10 w-full border-0 rounded-[10px] bg-[#0B0B0C] text-[#FAFAF9] text-[13px] font-medium cursor-pointer hover:bg-[#27272A] transition-colors"
            >
              Save salaries
            </button>
          </div>
        ) : scopedIncomingCash > 0 ? (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-[#71717A]">
                  {ownerFilter === 'me'
                    ? 'My incoming cash'
                    : ownerFilter === 'partner'
                      ? "Partner's incoming cash"
                      : 'Incoming cash'}
                </span>
                <span
                  data-testid="month-incoming-cash"
                  className="text-[20px] font-medium tracking-[-0.02em] tabular-nums text-[#0B0B0C]"
                >
                  {formatEuro(scopedIncomingCash)}
                </span>
              </div>
              <div className="flex flex-col items-end gap-0.5">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-[#71717A]">
                    {overBy > 0 ? 'Over by' : 'Auto-saved'}
                  </span>
                  {autoSaved > 0 && savingsRatePct !== null && (
                    <Pill tone="positive">{savingsRatePct}% saved</Pill>
                  )}
                </div>
                <span
                  data-testid="month-remaining-cash"
                  className={`text-[20px] font-medium tracking-[-0.02em] tabular-nums ${
                    overBy === 0 ? 'text-[#1F8A4C]' : 'text-[#DC2626]'
                  }`}
                >
                  {formatEuro(overBy > 0 ? overBy : autoSaved)}
                </span>
              </div>
            </div>

            {(ownerFilter === 'all' || extraIncomingTotal > 0) && (
              <span className="text-[12px] text-[#71717A] tabular-nums">
                {ownerFilter === 'all'
                  ? `Me ${formatEuro(salaryMe)} · Partner ${formatEuro(salaryPartner)}`
                  : `${ownerFilter === 'me' ? 'Me' : 'Partner'} ${formatEuro(
                      ownerFilter === 'me' ? salaryMe : salaryPartner,
                    )}`}
                {extraIncomingTotal > 0 ? ` · +${formatEuro(extraIncomingTotal)} incoming` : ''}
              </span>
            )}

            <div className="h-1.5 w-full rounded-full bg-[#F0F0ED] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all ${
                  overBy === 0 ? 'bg-[#0B0B0C]' : 'bg-[#DC2626]'
                }`}
                style={{ width: `${currentMonthPct}%` }}
              />
            </div>

            <span className="text-[12px] text-[#71717A] tabular-nums">
              Spent in {currentMonthShort}: {formatEuro(currentMonthSpentTotal)} ({formatEuro(currentMonthRecurringTotal)} recurring · {formatEuro(currentMonthOneOffTotal)} one-off)
            </span>

            {extraIncomingEntries.length > 0 && (
              <div
                data-testid="month-incoming-list"
                className="flex flex-col gap-1 pt-2 border-t border-[#F0F0ED]"
              >
                <span className="text-[11px] font-medium uppercase tracking-[0.04em] text-[#71717A]">
                  Incoming this month
                </span>
                <div className="flex flex-col">
                  {extraIncomingEntries.map((entry, idx) => (
                    <div
                      key={entry.id}
                      className={`flex items-center justify-between gap-2 py-1.5 group ${
                        idx > 0 ? 'border-t border-[#F0F0ED]' : ''
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[13px] text-[#0B0B0C] truncate">
                          {entry.name}
                        </span>
                        {entry.owner === 'partner' && <Pill tone="tertiary">Partner</Pill>}
                        {entry.source && (
                          <span className="text-[11px] text-[#A1A1AA] truncate">
                            · {entry.source}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 flex-none">
                        <span className="text-[13px] font-medium tabular-nums text-[#1F8A4C]">
                          +{formatEuro(entry.amount)}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            void handleDeleteIncoming(entry.id);
                          }}
                          aria-label={`Delete incoming ${entry.name}`}
                          className="w-7 h-7 flex items-center justify-center rounded-lg text-[#A1A1AA] hover:text-[#DC2626] hover:bg-[rgba(220,38,38,0.06)] transition-colors cursor-pointer"
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="m-0 text-[12px] leading-[1.45] text-[#71717A]">
              Add monthly salaries for you and your partner so each month starts with your combined incoming cash.
            </p>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex justify-between items-baseline">
          <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] whitespace-nowrap flex-none">
            By category
          </h2>
          {selectedCategory && (
            <button
              type="button"
              onClick={() => setSelectedCategory(null)}
              className="border-0 bg-transparent p-0 text-[12px] text-[#71717A] hover:text-[#0B0B0C] cursor-pointer"
            >
              Clear filter
            </button>
          )}
        </div>

        {chartData.length === 0 ? (
          <div className="flex flex-col gap-2">
            <div className="h-[6px] rounded-[3px] bg-[#F0F0ED]" aria-hidden="true" />
            <p className="text-[13px] text-[#A1A1AA] py-2">No spending in this period.</p>
          </div>
        ) : (
          <>
            <div className="flex h-[6px] rounded-[3px] overflow-hidden gap-[2px]">
              {chartData.map(c => (
                <div
                  key={c.name}
                  style={{
                    flex: c.value,
                    backgroundColor: CATEGORY_HEX[c.name] ?? CATEGORY_HEX[ExpenseCategory.OTHER],
                    opacity: selectedCategory && selectedCategory !== c.name ? 0.2 : 1,
                  }}
                />
              ))}
            </div>
            <div className="flex flex-col border-t border-[#EAEAE7]">
              {chartData.map(c => {
                const pct = Math.round((c.value / (periodTotal || 1)) * 100);
                const active = selectedCategory === c.name;
                const dimmed = selectedCategory !== null && !active;
                return (
                  <button
                    key={c.name}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedCategory(active ? null : c.name)}
                    className={`grid grid-cols-[auto_1fr_auto_auto] items-center gap-3 py-3 border-0 border-b border-[#EAEAE7] bg-transparent cursor-pointer text-left transition-opacity ${
                      dimmed ? 'opacity-40' : 'opacity-100'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className="w-2 h-2 rounded-[2px] flex-none"
                      style={{
                        backgroundColor:
                          CATEGORY_HEX[c.name] ?? CATEGORY_HEX[ExpenseCategory.OTHER],
                      }}
                    />
                    <span className="text-[14px] text-[#0B0B0C]">{c.name}</span>
                    <span className="font-mono text-[11px] text-[#A1A1AA] tabular-nums">
                      {pct}%
                    </span>
                    <span className="text-[14px] text-[#0B0B0C] tabular-nums min-w-[72px] text-right">
                      {formatEuro(c.value)}
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}
      </div>

      <div className="flex flex-col gap-3" data-testid="recurring-section">
        <div className="flex justify-between items-baseline">
          <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] whitespace-nowrap flex-none">
            Recurring
          </h2>
          <span className="text-[13px] text-[#71717A] tabular-nums">
            {formatEuro(recurringMonthlyTotal)}/mo
          </span>
        </div>
        <div className="bg-white border border-[#EAEAE7] rounded-[14px] px-4 py-1">
          {recurringExpensesList.length === 0 ? (
            <p className="py-4 text-[13px] text-[#A1A1AA]">No recurring bills.</p>
          ) : (
            recurringExpensesList.map((expense, i) => (
              <RecurringRow
                key={expense.id}
                expense={expense}
                divider={i > 0}
                onDelete={id => {
                  void handleDelete(id);
                }}
              />
            ))
          )}
        </div>
      </div>

      <div className="flex flex-col gap-3" data-testid="subscriptions-section">
        <div className="flex justify-between items-baseline">
          <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] whitespace-nowrap flex-none">
            Subscriptions
          </h2>
          <span className="text-[13px] text-[#71717A] tabular-nums">
            {formatEuro(subscriptionsMonthlyTotal)}/mo
          </span>
        </div>
        <div className="bg-white border border-[#EAEAE7] rounded-[14px] px-4 py-1">
          {subscriptionsList.length === 0 ? (
            <p className="py-4 text-[13px] text-[#A1A1AA]">No subscriptions.</p>
          ) : (
            subscriptionsList.map((expense, i) => (
              <RecurringRow
                key={expense.id}
                expense={expense}
                divider={i > 0}
                onDelete={id => {
                  void handleDelete(id);
                }}
              />
            ))
          )}
        </div>
        {subscriptionsList.length > 0 && (
          <p className="text-[12px] text-[#A1A1AA] tabular-nums">
            {subscriptionsList.length} active · {formatEuro(subscriptionsMonthlyTotal * 12)} per year
          </p>
        )}
      </div>

      <div className="flex flex-col gap-3" data-testid="transactions-section">
        <div className="flex justify-between items-baseline">
          <h2 className="m-0 text-[15px] font-medium tracking-[-0.01em] whitespace-nowrap flex-none">
            {selectedCategory ?? 'Transactions'}
          </h2>
          <span className="font-mono text-[11px] text-[#A1A1AA] tabular-nums">
            {txList.length}
          </span>
        </div>
        <div className="flex flex-col border-t border-[#EAEAE7]">
          {txList.length === 0 ? (
            <p className="py-6 text-[13px] text-[#A1A1AA]">No transactions yet.</p>
          ) : (
            txList.map(expense => (
              <div
                key={expense.id}
                className="grid grid-cols-[52px_1fr_auto] gap-3 items-center py-3 border-b border-[#EAEAE7] group"
              >
                <span className="font-mono text-[11px] text-[#A1A1AA] tabular-nums">
                  {formatTxDate(expense.date)}
                </span>
                <div className="flex flex-col gap-0.5 min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[14px] text-[#0B0B0C] truncate">
                      {expense.name}
                    </span>
                    {expense.owner === 'partner' && <Pill tone="tertiary">Partner</Pill>}
                  </div>
                  <span className="text-[12px] text-[#A1A1AA] truncate">
                    {expense.category}
                    {expense.vendor ? ` · ${expense.vendor}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-1 flex-none">
                  <span className="text-[14px] text-[#0B0B0C] tabular-nums">
                    {formatEuro(expense.amount)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      void handleDelete(expense.id);
                    }}
                    aria-label={`Delete ${expense.name}`}
                    className="w-8 h-8 flex items-center justify-center rounded-lg text-[#A1A1AA] hover:text-[#DC2626] hover:bg-[rgba(220,38,38,0.06)] transition-colors md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 cursor-pointer"
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={openSheet}
        className="fixed right-5 bottom-[calc(84px+var(--safe-bottom))] z-30 h-11 border-0 rounded-full bg-[#0B0B0C] text-[#FAFAF9] pl-3.5 pr-[18px] flex items-center gap-1.5 text-[14px] font-medium whitespace-nowrap cursor-pointer shadow-[0_4px_16px_rgba(0,0,0,0.12)] hover:bg-[#27272A] transition-colors"
      >
        <Plus size={18} aria-hidden="true" />
        Log expense
      </button>

      {sheetOpen &&
        (() => {
          const logSheet = (
            <>
              <div
                aria-hidden="true"
                onClick={closeSheet}
                className="fixed inset-0 bg-[rgba(11,11,12,0.25)] z-40 animate-scrim-in"
              />
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Log expense"
                className="fixed left-0 right-0 bottom-0 md:left-1/2 md:right-auto md:bottom-auto md:top-1/2 md:w-[440px] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-[20px] z-50 bg-[#FAFAF9] border-t md:border border-[#EAEAE7] rounded-t-[20px] shadow-[0_-8px_32px_rgba(0,0,0,0.16)] max-h-[90dvh] flex flex-col overflow-hidden animate-sheet-in"
              >
                <div className="flex-none px-5 pt-3 pb-3 flex flex-col gap-3 border-b border-[#EAEAE7]">
                  <div
                    className="w-9 h-1 rounded-[2px] bg-[#E4E4E0] self-center md:hidden"
                    aria-hidden="true"
                  />
                  <div className="flex justify-between items-center">
                    <h2 className="m-0 text-[17px] font-medium tracking-[-0.01em] text-[#0B0B0C]">
                      Log expense
                    </h2>
                    <button
                      type="button"
                      onClick={closeSheet}
                      aria-label="Close"
                      className="border-0 bg-transparent p-1 text-[#71717A] hover:text-[#0B0B0C] cursor-pointer"
                    >
                      <X size={20} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto app-scroll px-5 py-4 flex flex-col gap-5">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[14px] text-[#0B0B0C]">Entry type</span>
                    <ChipGroup
                      aria-label="Entry type"
                      value={entryType}
                      onChange={next => {
                        setEntryType(next);
                        setFormError(null);
                      }}
                      options={ENTRY_TYPE_OPTIONS}
                    />
                  </div>

                  <div className="flex items-baseline gap-1 border-b border-[#EAEAE7] pb-3">
                    <span className="text-[32px] font-medium text-[#A1A1AA]">€</span>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="any"
                      aria-label="Amount"
                      placeholder="0.00"
                      value={newAmount}
                      onChange={e => setNewAmount(e.target.value)}
                      className="flex-1 min-w-0 border-0 bg-transparent outline-none p-0 text-[40px] font-medium tracking-[-0.04em] tabular-nums text-[#0B0B0C] placeholder:text-[#A1A1AA] focus:ring-0"
                    />
                  </div>

                  <input
                    type="text"
                    aria-label="Description"
                    placeholder="Description"
                    value={newName}
                    onChange={e => setNewName(e.target.value)}
                    className="h-11 w-full border border-[#E4E4E0] rounded-[10px] px-3 text-[15px] bg-white text-[#0B0B0C] placeholder:text-[#A1A1AA] outline-none focus:border-[#0B0B0C] focus:ring-0"
                  />

                  {entryType === 'expense' && (
                    <div
                      role="group"
                      aria-label="Category"
                      className="flex flex-wrap gap-2"
                    >
                      {Object.values(ExpenseCategory).map(cat => {
                        const active = newCategory === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setNewCategory(cat)}
                            className={`rounded-full px-3.5 py-[7px] text-[13px] border cursor-pointer transition-colors ${
                              active
                                ? 'bg-[#0B0B0C] text-[#FAFAF9] border-[#0B0B0C]'
                                : 'bg-white text-[#0B0B0C] border-[#E4E4E0] hover:border-[#0B0B0C]'
                            }`}
                          >
                            {cat}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[14px] text-[#0B0B0C]">
                      {entryType === 'incoming' ? 'Received by' : 'Paid by'}
                    </span>
                    <ChipGroup
                      aria-label={entryType === 'incoming' ? 'Received by' : 'Paid by'}
                      value={newOwner}
                      onChange={setNewOwner}
                      options={OWNER_OPTIONS}
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <input
                      id="expense-date"
                      type="date"
                      aria-label="Date"
                      value={newDate}
                      onChange={e => setNewDate(e.target.value)}
                      className="h-11 w-full border border-[#E4E4E0] rounded-[10px] px-3 text-[13px] bg-white text-[#0B0B0C] tabular-nums outline-none focus:border-[#0B0B0C] focus:ring-0"
                    />
                    {entryType === 'incoming' ? (
                      <input
                        id="incoming-source"
                        type="text"
                        aria-label="Source"
                        placeholder="Source (optional)"
                        value={newSource}
                        onChange={e => setNewSource(e.target.value)}
                        className="h-11 w-full border border-[#E4E4E0] rounded-[10px] px-3 text-[13px] bg-white text-[#0B0B0C] placeholder:text-[#A1A1AA] outline-none focus:border-[#0B0B0C] focus:ring-0"
                      />
                    ) : (
                      <input
                        id="expense-vendor"
                        type="text"
                        aria-label="Vendor"
                        placeholder="Vendor (optional)"
                        value={newVendor}
                        onChange={e => setNewVendor(e.target.value)}
                        className="h-11 w-full border border-[#E4E4E0] rounded-[10px] px-3 text-[13px] bg-white text-[#0B0B0C] placeholder:text-[#A1A1AA] outline-none focus:border-[#0B0B0C] focus:ring-0"
                      />
                    )}
                  </div>

                  {entryType === 'expense' && (
                    <div className="flex flex-col border-t border-[#EAEAE7]">
                      <SwitchRow
                        label="Recurring monthly"
                        checked={newIsRecurring}
                        onToggle={handleToggleRecurring}
                      />

                      {newIsRecurring && (
                        <div className="flex items-center justify-between gap-3 py-2.5 border-b border-[#EAEAE7]">
                          <label
                            htmlFor="expense-frequency"
                            className="text-[13px] text-[#71717A]"
                          >
                            Frequency
                          </label>
                          <Select
                            id="expense-frequency"
                            value={newRecurringFrequency}
                            onChange={e =>
                              setNewRecurringFrequency(e.target.value as RecurringFrequency)
                            }
                            className="!w-auto min-w-[140px] !h-9 !text-[13px]"
                          >
                            <option value="weekly">Weekly</option>
                            <option value="bi-weekly">Bi-weekly</option>
                            <option value="monthly">Monthly</option>
                            <option value="quarterly">Quarterly</option>
                            <option value="yearly">Yearly</option>
                          </Select>
                        </div>
                      )}

                      <SwitchRow
                        label="Subscription"
                        checked={newIsSubscription}
                        onToggle={handleToggleSubscription}
                      />
                      <SwitchRow
                        label="Essential"
                        checked={newIsEssential}
                        onToggle={() => setNewIsEssential(prev => !prev)}
                      />
                    </div>
                  )}

                  <FormError>{formError}</FormError>
                </div>

                <div
                  data-testid="sheet-actions"
                  className="flex-none border-t border-[#EAEAE7] bg-[#FAFAF9] px-5 pt-3 app-sheet-safe"
                >
                  <button
                    type="button"
                    onClick={() => {
                      void handleAdd();
                    }}
                    className="h-12 w-full border-0 rounded-[12px] bg-[#0B0B0C] text-[#FAFAF9] text-[15px] font-medium cursor-pointer hover:bg-[#27272A] transition-colors"
                  >
                    Save
                  </button>
                </div>
              </div>
            </>
          );
          return typeof document !== 'undefined' ? createPortal(logSheet, document.body) : logSheet;
        })()}
    </section>
  );
};
