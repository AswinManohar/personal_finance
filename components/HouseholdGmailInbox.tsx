import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertCircle, Mail, RefreshCw } from 'lucide-react';
import { Expense, ExpenseCategory, ExpenseOwner, IncomingEntry } from '../types';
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
import { newId } from '../utils/id';
import {
  ChipGroup,
  Field,
  FieldLabel,
  FormError,
  GhostButton,
  Input,
  Pill,
  PrimaryButton,
  Select,
} from './ui';

interface HouseholdGmailInboxProps {
  onAddExpense: (expense: Expense) => Promise<void>;
  onAddIncoming?: (entry: IncomingEntry) => Promise<void>;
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
  onAddIncoming?: (entry: IncomingEntry) => Promise<void>;
  onDismissed: (captureId: string) => void;
}

const HouseholdCaptureReview: React.FC<ReviewDialogProps> = ({
  item,
  onCancel,
  onConfirmed,
  onAddIncoming,
  onDismissed,
}) => {
  const addable = isHouseholdCaptureAddable(item.kind);
  const incomingAddable = item.kind === 'incoming' && Boolean(onAddIncoming);
  const dialogTitle = addable
    ? 'Review Gmail capture'
    : incomingAddable
      ? 'Review incoming cash'
      : 'Information only';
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

  const handleConfirmIncoming = async () => {
    if (!onAddIncoming) return;
    const parsedAmount = parseFloat(amount.replace(',', '.'));
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      setError('Enter a valid amount greater than zero.');
      return;
    }
    const finalName = name.trim() || item.counterparty;
    setSubmitting(true);
    setError(null);
    try {
      await onAddIncoming({
        id: newId(),
        name: finalName,
        amount: parsedAmount,
        date,
        source: 'Sparkasse',
        owner,
      });
      await dismissGmailCapture(item.id);
      onDismissed(item.id);
    } catch (err: unknown) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Failed to add incoming cash. Please try again.',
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

  const content = (
    <>
      <div
        aria-hidden="true"
        onClick={onCancel}
        className="fixed inset-0 bg-[rgba(11,11,12,0.25)] z-40 animate-scrim-in"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={dialogTitle}
        className="fixed left-0 right-0 bottom-0 md:left-1/2 md:right-auto md:bottom-auto md:top-1/2 md:w-[440px] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-[20px] z-50 bg-[#FAFAF9] border-t md:border border-[#EAEAE7] rounded-t-[20px] shadow-[0_-8px_32px_rgba(0,0,0,0.16)] max-h-[90dvh] flex flex-col overflow-hidden animate-sheet-in"
      >
        <div className="flex-none px-5 pt-3 pb-3 flex flex-col gap-3 border-b border-[#EAEAE7]">
          <div className="w-9 h-1 rounded-full bg-[#E4E4E0] mx-auto md:hidden" aria-hidden="true" />

          <div className="flex items-center justify-between gap-2">
            <h2 className="m-0 text-[17px] font-medium tracking-[-0.01em] text-[#0B0B0C]">
              {dialogTitle}
            </h2>
            <Pill tone={item.owner === 'partner' ? 'tertiary' : 'neutral'}>
              {item.owner === 'partner' ? 'Partner' : 'Me'}
            </Pill>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto app-scroll px-5 py-4 flex flex-col gap-3.5">
          {item.kind === 'incoming' && (
            <p className="text-[12px] text-[#71717A] m-0">
              {incomingAddable
                ? 'Incoming credit — will be added to your monthly incoming cash.'
                : 'Incoming credit — not logged as an expense.'}
            </p>
          )}
          {item.kind === 'settlement' && (
            <p className="text-[12px] text-[#71717A] m-0">
              Credit card settlement — individual card charges are tracked separately.
            </p>
          )}
          {item.kind === 'flagged' && item.reason && (
            <p className="text-[12px] font-medium text-[#DC2626] flex items-center gap-1.5 m-0">
              <AlertCircle size={14} className="flex-none" />
              Please check: {item.reason}
            </p>
          )}

          <p className="font-mono text-[12px] text-[#71717A] p-3 rounded-[10px] bg-white border border-[#EAEAE7] whitespace-pre-wrap m-0">
            {item.raw_line}
          </p>

          {(addable || incomingAddable) && (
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
              {addable && (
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
              )}
              <Field label="Date" htmlFor="household-gmail-date">
                <Input
                  id="household-gmail-date"
                  type="date"
                  value={date}
                  onChange={e => setDate(e.target.value)}
                />
              </Field>
              <div className="flex flex-col gap-1.5">
                <FieldLabel className="ml-1">
                  {incomingAddable ? 'Received by' : 'Owner'}
                </FieldLabel>
                <ChipGroup
                  aria-label={incomingAddable ? 'Received by' : 'Capture owner'}
                  value={owner}
                  onChange={setOwner}
                  options={[
                    { value: 'me' as ExpenseOwner, label: 'Me' },
                    { value: 'partner' as ExpenseOwner, label: 'Partner' },
                  ]}
                />
              </div>
            </>
          )}

          <FormError>{error}</FormError>
        </div>

        <div
          data-testid="sheet-actions"
          className="flex-none border-t border-[#EAEAE7] bg-[#FAFAF9] px-5 pt-3 app-sheet-safe flex flex-col gap-2.5"
        >
          {addable && (
            <PrimaryButton onClick={() => { void handleConfirm(); }} disabled={submitting}>
              {submitting ? 'Adding…' : 'Confirm & Add'}
            </PrimaryButton>
          )}
          {incomingAddable && (
            <PrimaryButton onClick={() => { void handleConfirmIncoming(); }} disabled={submitting}>
              {submitting ? 'Adding…' : 'Add incoming cash'}
            </PrimaryButton>
          )}
          <div className="grid grid-cols-2 gap-3">
            <GhostButton onClick={onCancel} disabled={submitting}>
              Cancel
            </GhostButton>
            <GhostButton onClick={() => { void handleDismiss(); }} disabled={submitting}>
              Dismiss
            </GhostButton>
          </div>
        </div>
      </div>
    </>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export const HouseholdGmailInbox: React.FC<HouseholdGmailInboxProps> = ({
  onAddExpense,
  onAddIncoming,
}) => {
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
      <div className="bg-white border border-[#EAEAE7] rounded-[14px] px-4 py-3.5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Mail size={15} className="text-[#0B0B0C] flex-none" aria-hidden="true" />
            <h2 className="m-0 text-[14px] font-medium tracking-[-0.01em] text-[#0B0B0C] truncate">
              Household Gmail (Sparkasse)
            </h2>
          </div>
          <GhostButton
            size="sm"
            onClick={() => { void handleSync(); }}
            disabled={syncing}
            className="!h-9 !px-3 !text-[12px]"
          >
            <RefreshCw size={13} className={syncing ? 'animate-spin' : ''} aria-hidden="true" />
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
                  className="inline-flex flex-wrap items-center gap-1.5 px-2.5 py-1 rounded-[8px] bg-[#F5F5F3] border border-[#EAEAE7] text-[12px]"
                >
                  <Pill tone={conn.owner === 'partner' ? 'tertiary' : 'neutral'}>
                    {conn.owner === 'partner' ? 'Partner' : 'Me'}
                  </Pill>
                  <span className="text-[#71717A] truncate max-w-[200px]">{conn.email}</span>
                  {failed && <Pill tone="negative">Sync failed</Pill>}
                  {suspicious && <Pill tone="negative">Check wording</Pill>}
                </div>
              );
            })}
          </div>
        )}

        <FormError>{syncError}</FormError>

        {pending.length === 0 ? (
          <p className="text-[12px] text-[#A1A1AA] m-0">
            No pending Sparkasse captures.
          </p>
        ) : (
          <div className="flex flex-col border-t border-[#F0F0ED]">
            {pending.map((item, idx) => (
              <div
                key={item.id}
                className={`flex items-center justify-between gap-3 py-2.5 ${
                  idx < pending.length - 1 ? 'border-b border-[#F0F0ED]' : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => setReviewing(item)}
                  className="flex flex-col gap-1 min-w-0 flex-1 text-left bg-transparent border-0 cursor-pointer p-0"
                >
                  <span className="text-[14px] font-medium text-[#0B0B0C] truncate">
                    {item.counterparty}
                  </span>
                  <span className="flex gap-1 flex-wrap items-center">
                    <Pill tone={item.owner === 'partner' ? 'tertiary' : 'neutral'}>
                      {item.owner === 'partner' ? 'Partner' : 'Me'}
                    </Pill>
                    <Pill tone="neutral">{formatRelativeTime(item.posted_at)}</Pill>
                    {item.kind === 'incoming' && <Pill tone="positive">Incoming</Pill>}
                    {item.kind === 'settlement' && <Pill tone="tertiary">Settlement</Pill>}
                    {item.kind === 'flagged' && <Pill tone="negative">Flagged</Pill>}
                  </span>
                </button>
                <span className="text-[14px] font-medium tabular-nums text-[#0B0B0C] flex-none">
                  {formatCaptureAmount(item)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {reviewing && (
        <HouseholdCaptureReview
          item={reviewing}
          onCancel={() => setReviewing(null)}
          onConfirmed={handleConfirmed}
          onAddIncoming={onAddIncoming}
          onDismissed={handleDismissed}
        />
      )}
    </>
  );
};
