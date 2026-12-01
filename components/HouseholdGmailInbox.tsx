import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Mail, RefreshCw } from 'lucide-react';
import { Expense, ExpenseCategory, ExpenseOwner } from '../types';
import {
  confirmGmailCapture,
  dismissGmailCapture,
  getGmailConnections,
  getPendingGmailCaptures,
  hasSupabaseSession,
  isHouseholdCaptureAddable,
  syncGmail,
  type GmailConnectionSummary,
  type PendingGmailCapture,
} from '../services/householdGmail';
import { berlinYmd, todayYmd } from '../utils/expenseDate';
import {
  Card,
  ChipGroup,
  Field,
  FieldLabel,
  FormError,
  GhostButton,
  Input,
  ListRow,
  Pill,
  PrimaryButton,
  SectionLabel,
  Select,
} from './ui';

interface HouseholdGmailInboxProps {
  onAddExpense: (expense: Expense) => Promise<void>;
}

const formatRelativeTime = (iso: string): string => {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const minutes = Math.floor((Date.now() - ts) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
};

const formatCaptureAmount = (item: PendingGmailCapture): string => {
  if (item.amount === null) return '—';
  const sign = item.kind === 'incoming' ? '+' : '−';
  return `${sign}€${item.amount.toFixed(2)}`;
};

const isSuspiciousActive = (conn: GmailConnectionSummary): boolean => {
  if (!conn.last_suspicious_at) return false;
  const sus = Date.parse(conn.last_suspicious_at);
  if (Number.isNaN(sus)) return false;
  if (!conn.last_capture_at) return true;
  const cap = Date.parse(conn.last_capture_at);
  return Number.isNaN(cap) || sus >= cap;
};

const defaultDateForCapture = (postedAt: string): string => {
  const ts = Date.parse(postedAt);
  return Number.isNaN(ts) ? todayYmd() : berlinYmd(ts);
};

interface ReviewDialogProps {
  item: PendingGmailCapture;
  onCancel: () => void;
  onConfirmed: (captureId: string, expense: Expense) => Promise<void>;
  onDismissed: (captureId: string) => void;
}

const HouseholdCaptureReview: React.FC<ReviewDialogProps> = ({
  item,
  onCancel,
  onConfirmed,
  onDismissed,
}) => {
  const addable = isHouseholdCaptureAddable(item.kind);
  const [name, setName] = useState(item.counterparty);
  const [amount, setAmount] = useState(item.amount !== null ? String(item.amount) : '');
  const [category, setCategory] = useState<ExpenseCategory>(ExpenseCategory.OTHER);
  const [date, setDate] = useState(() => defaultDateForCapture(item.posted_at));
  const [owner, setOwner] = useState<ExpenseOwner>(item.owner);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    const parsedAmount = parseFloat(amount.replace(',', '.'));
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Enter a valid amount greater than zero.');
      return;
    }
    const finalName = name.trim() || item.counterparty;
    setSubmitting(true);
    setError(null);
    try {
      const result = await confirmGmailCapture(item.id, {
        name: finalName,
        amount: parsedAmount,
        category,
        date,
        owner,
        vendor: item.counterparty,
      });
      await onConfirmed(item.id, result.expense);
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to confirm expense. Please try again.',
      );
      setSubmitting(false);
    }
  };

  const handleDismiss = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await dismissGmailCapture(item.id);
      onDismissed(item.id);
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to dismiss capture.',
      );
      setSubmitting(false);
    }
  };

  return (
    <>
      <div aria-hidden="true" className="fixed inset-0 bg-[rgba(13,14,18,0.6)] z-40" />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={addable ? 'Review Gmail capture' : 'Information only'}
        className="fixed left-0 right-0 bottom-0 md:left-1/2 md:right-auto md:bottom-auto md:top-1/2 md:w-[440px] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-card z-50 bg-surface-container rounded-t-sheet px-4 pt-4 pb-6 app-sheet-safe shadow-[0_-8px_32px_rgba(0,0,0,0.4)] max-h-[85%] overflow-y-auto app-scroll flex flex-col gap-3"
      >
        <div className="w-9 h-1 rounded-full bg-outline-variant mx-auto md:hidden" aria-hidden="true" />

        <div className="flex items-center justify-between gap-2">
          <SectionLabel>{addable ? 'Review Gmail capture' : 'Information only'}</SectionLabel>
          <Pill tone={item.owner === 'partner' ? 'tertiary' : 'primary'}>
            {item.owner === 'partner' ? 'Partner' : 'Me'}
          </Pill>
        </div>

        {item.kind === 'incoming' && (
          <p className="text-label text-secondary opacity-80">
            Incoming credit — not logged as an expense.
          </p>
        )}
        {item.kind === 'settlement' && (
          <p className="text-label text-secondary opacity-80">
            Credit card settlement — individual card charges are tracked separately.
          </p>
        )}
        {item.kind === 'flagged' && item.reason && (
          <p className="text-label text-negative flex items-center gap-1.5">
            <AlertCircle size={14} className="flex-none" />
            Please check: {item.reason}
          </p>
        )}

        <p className="text-label text-secondary p-3 rounded-field bg-surface-container-highest/30 whitespace-pre-wrap">
          {item.raw_line}
        </p>

        {addable && (
          <>
            <Field label="Name" htmlFor="household-gmail-name">
              <Input
                id="household-gmail-name"
                type="text"
                value={name}
                onChange={e => setName(e.target.value)}
              />
            </Field>
            <Field label="Amount (EUR)" htmlFor="household-gmail-amount">
              <Input
                id="household-gmail-amount"
                inputMode="decimal"
                value={amount}
                onChange={e => setAmount(e.target.value)}
              />
            </Field>
            <Field label="Category" htmlFor="household-gmail-category">
              <Select
                id="household-gmail-category"
                value={category}
                onChange={e => setCategory(e.target.value as ExpenseCategory)}
              >
                {Object.values(ExpenseCategory).map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </Select>
            </Field>
            <Field label="Date" htmlFor="household-gmail-date">
              <Input
                id="household-gmail-date"
                type="date"
                value={date}
                onChange={e => setDate(e.target.value)}
              />
            </Field>
            <div className="flex flex-col gap-1.5">
              <FieldLabel className="ml-1">Owner</FieldLabel>
              <ChipGroup
                aria-label="Capture owner"
                value={owner}
                onChange={setOwner}
                options={[
                  { value: 'me' as ExpenseOwner, label: 'Me' },
                  { value: 'partner' as ExpenseOwner, label: 'Partner' },
                ]}
              />
            </div>

            <PrimaryButton onClick={() => { void handleConfirm(); }} disabled={submitting}>
              {submitting ? 'Adding…' : 'Confirm & Add'}
            </PrimaryButton>
          </>
        )}

        <FormError>{error}</FormError>

        <div className="grid grid-cols-2 gap-3">
          <GhostButton onClick={onCancel} disabled={submitting}>
            Cancel
          </GhostButton>
          <GhostButton onClick={() => { void handleDismiss(); }} disabled={submitting}>
            Dismiss
          </GhostButton>
        </div>
      </div>
    </>
  );
};

export const HouseholdGmailInbox: React.FC<HouseholdGmailInboxProps> = ({ onAddExpense }) => {
  const [connections, setConnections] = useState<GmailConnectionSummary[]>([]);
  const [pending, setPending] = useState<PendingGmailCapture[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState<PendingGmailCapture | null>(null);

  const loadInbox = useCallback(async () => {
    const signedIn = await hasSupabaseSession();
    if (!signedIn) {
      setLoaded(true);
      return;
    }
    try {
      const [connRes, pendingItems] = await Promise.all([
        getGmailConnections(),
        getPendingGmailCaptures(),
      ]);
      setConnections(connRes.connections);
      setPending(pendingItems);
    } catch {
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const handleSync = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      const result = await syncGmail();
      setConnections(result.connections);
      const pendingItems = await getPendingGmailCaptures();
      setPending(pendingItems);
      if (result.failed_owners.length > 0) {
        setSyncError(`Sync failed for: ${result.failed_owners.join(', ')}`);
      }
    } catch (err: unknown) {
      setSyncError(
        err instanceof Error && err.message ? err.message : 'Sync failed.',
      );
    } finally {
      setSyncing(false);
    }
  };

  const handleConfirmed = async (captureId: string, expense: Expense) => {
    await onAddExpense(expense);
    setPending(prev => prev.filter(item => item.id !== captureId));
    setReviewing(null);
  };

  const handleDismissed = (captureId: string) => {
    setPending(prev => prev.filter(item => item.id !== captureId));
    setReviewing(null);
  };

  if (!loaded || (connections.length === 0 && pending.length === 0)) {
    return null;
  }

  return (
    <>
      <Card className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Mail size={16} className="text-primary flex-none" />
            <SectionLabel className="truncate">Household Gmail (Sparkasse)</SectionLabel>
          </div>
          <GhostButton size="sm" onClick={() => { void handleSync(); }} disabled={syncing}>
            <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />
            {syncing ? 'Syncing…' : 'Sync now'}
          </GhostButton>
        </div>

        {connections.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {connections.map(conn => {
              const failed = Boolean(conn.last_poll_failed_at);
              const suspicious = isSuspiciousActive(conn);
              return (
                <div
                  key={conn.owner}
                  className="inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1.5 rounded-field bg-surface-container-high text-label"
                >
                  <Pill tone={conn.owner === 'partner' ? 'tertiary' : 'primary'}>
                    {conn.owner === 'partner' ? 'Partner' : 'Me'}
                  </Pill>
                  <span className="text-secondary truncate max-w-[200px]">{conn.email}</span>
                  {failed && <Pill tone="negative">Sync failed</Pill>}
                  {suspicious && <Pill tone="negative">Check wording</Pill>}
                </div>
              );
            })}
          </div>
        )}

        <FormError>{syncError}</FormError>

        {pending.length === 0 ? (
          <p className="text-label text-secondary opacity-70">
            No pending Sparkasse captures.
          </p>
        ) : (
          <div className="flex flex-col">
            {pending.map((item, idx) => (
              <ListRow
                key={item.id}
                divider={idx < pending.length - 1}
                className="min-h-14 py-2"
              >
                <button
                  type="button"
                  onClick={() => setReviewing(item)}
                  className="flex flex-col gap-1 min-w-0 flex-1 text-left bg-transparent border-0 cursor-pointer p-0"
                >
                  <span className="text-body font-medium truncate">{item.counterparty}</span>
                  <span className="flex gap-1 flex-wrap items-center">
                    <Pill tone={item.owner === 'partner' ? 'tertiary' : 'primary'}>
                      {item.owner === 'partner' ? 'Partner' : 'Me'}
                    </Pill>
                    <Pill tone="neutral">{formatRelativeTime(item.posted_at)}</Pill>
                    {item.kind === 'incoming' && <Pill tone="tertiary">Incoming</Pill>}
                    {item.kind === 'settlement' && <Pill tone="tertiary">Settlement</Pill>}
                    {item.kind === 'flagged' && <Pill tone="negative">Flagged</Pill>}
                  </span>
                </button>
                <span className="text-body font-bold tabular-nums flex-none">
                  {formatCaptureAmount(item)}
                </span>
              </ListRow>
            ))}
          </div>
        )}
      </Card>

      {reviewing && (
        <HouseholdCaptureReview
          item={reviewing}
          onCancel={() => setReviewing(null)}
          onConfirmed={handleConfirmed}
          onDismissed={handleDismissed}
        />
      )}
    </>
  );
};
