import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Expense, ExpenseCategory, ExpenseOwner, IncomingEntry } from '../types';
import { isAddable } from '../utils/sparkasseEmail';
import { recallLocalMerchant, learnMerchant } from '../services/advanziaCapture';
import { newId } from '../utils/id';
import type { SparkasseItem } from '../services/sparkasseCapture';
import {
  ChipGroup,
  Field,
  FormError,
  GhostButton,
  Input,
  Pill,
  PrimaryButton,
  Select,
} from './ui';
import { berlinYmd } from '../utils/expenseDate';

/**
 * Turning a captured Kartenumsatz into an expense, or an incoming credit into
 * an IncomingEntry when `onAddIncoming` is supplied.
 *
 * `settlement` items (and `incoming` items when `onAddIncoming` is absent)
 * reach this sheet for READING only. They have no save control at all —
 * absent, not disabled — so there is no code path from them to an Expense.
 */

const OWNER_OPTIONS: { value: ExpenseOwner; label: string }[] = [
  { value: 'me', label: 'Me' },
  { value: 'partner', label: 'Partner' },
];

export const SparkasseReview: React.FC<{
  item: SparkasseItem;
  onCancel: () => void;
  onDismiss: () => void;
  onConfirm: (expense: Expense) => Promise<void>;
  onAddIncoming?: (entry: IncomingEntry) => Promise<void>;
}> = ({ item, onCancel, onDismiss, onConfirm, onAddIncoming }) => {
  const { line } = item;
  const remembered = recallLocalMerchant(line.counterparty);

  const [name, setName] = useState(remembered?.name ?? line.counterparty);
  const [amount, setAmount] = useState(line.amount !== null ? String(line.amount) : '');
  const [category, setCategory] = useState<ExpenseCategory>(
    remembered?.category ?? ExpenseCategory.OTHER,
  );
  const [date, setDate] = useState(berlinYmd(item.postedAt));
  const [owner, setOwner] = useState<ExpenseOwner>(item.owner ?? 'me');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const addable = isAddable(line.kind);
  const incomingAddable = line.kind === 'incoming' && Boolean(onAddIncoming);
  const dialogTitle = addable
    ? 'Umsatz prüfen'
    : incomingAddable
      ? 'Geldeingang prüfen'
      : 'Nur zur Information';

  const save = async () => {
    const value = parseFloat(amount.replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) {
      setError('Bitte einen gültigen Betrag eingeben.');
      return;
    }
    setSaving(true);
    setError(null);
    const finalName = name.trim() || line.counterparty;
    try {
      await onConfirm({
        id: newId(),
        name: finalName,
        amount: value,
        category,
        date,
        isRecurring: false,
        vendor: line.counterparty,
        owner,
      });
      learnMerchant(line.counterparty, { name: finalName, category });
    } catch {
      setError('Speichern fehlgeschlagen. Bitte erneut versuchen.');
      setSaving(false);
    }
  };

  const saveIncoming = async () => {
    if (!onAddIncoming) return;
    const value = parseFloat(amount.replace(',', '.'));
    if (!Number.isFinite(value) || value <= 0) {
      setError('Bitte einen gültigen Betrag eingeben.');
      return;
    }
    setSaving(true);
    setError(null);
    const finalName = name.trim() || line.counterparty;
    try {
      await onAddIncoming({
        id: newId(),
        name: finalName,
        amount: value,
        date,
        source: 'Sparkasse',
        owner,
      });
    } catch {
      setError('Speichern fehlgeschlagen. Bitte erneut versuchen.');
      setSaving(false);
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
          <div
            className="w-9 h-1 rounded-full bg-[#E4E4E0] mx-auto md:hidden"
            aria-hidden="true"
          />

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="m-0 text-[17px] font-medium tracking-[-0.01em] text-[#0B0B0C] truncate">
                {dialogTitle}
              </h2>
              {item.owner === 'partner' && <Pill tone="tertiary">Partner</Pill>}
            </div>
            <button
              type="button"
              onClick={onCancel}
              aria-label="Schließen"
              className="border-0 bg-transparent p-1 text-[#71717A] hover:text-[#0B0B0C] cursor-pointer"
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto app-scroll px-5 py-4 flex flex-col gap-3.5">
          {line.kind === 'incoming' && (
            <p className="text-[12px] text-[#71717A] m-0">
              {incomingAddable
                ? 'Geldeingang — wird deinem monatlichen Einkommen hinzugefügt.'
                : 'Geldeingang — wird nicht als Ausgabe erfasst.'}
            </p>
          )}
          {line.kind === 'settlement' && (
            <p className="text-[12px] text-[#71717A] m-0">
              Abrechnung der Advanzia-Kreditkarte. Die einzelnen Zahlungen wurden bereits
              über die Benachrichtigungen erfasst — nicht noch einmal hinzufügen.
            </p>
          )}
          {line.kind === 'flagged' && line.reason && (
            <p className="text-[12px] font-medium text-[#DC2626] m-0">
              Bitte prüfen: {line.reason}
            </p>
          )}
          {item.possibleDuplicateOf && (
            <p className="text-[12px] font-medium text-[#DC2626] m-0">
              Möglicherweise doppelt.
            </p>
          )}

          {/* The raw line is always visible — the parser is never the last word. */}
          <p className="font-mono text-[12px] text-[#71717A] p-3 rounded-[10px] bg-white border border-[#EAEAE7] whitespace-pre-wrap m-0">
            {line.raw}
          </p>

          {(addable || incomingAddable) && (
            <>
              <Field label="Name" htmlFor="sparkasse-name">
                <Input
                  id="sparkasse-name"
                  type="text"
                  value={name}
                  onChange={e => setName(e.target.value)}
                />
              </Field>
              <Field label="Betrag (EUR)" htmlFor="sparkasse-amount">
                <Input
                  id="sparkasse-amount"
                  inputMode="decimal"
                  value={amount}
                  onChange={e => setAmount(e.target.value)}
                />
              </Field>
              {addable && (
                <Field label="Kategorie" htmlFor="sparkasse-category">
                  <Select
                    id="sparkasse-category"
                    value={category}
                    onChange={e => setCategory(e.target.value as ExpenseCategory)}
                  >
                    {Object.values(ExpenseCategory).map(c => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <Field label="Datum" htmlFor="sparkasse-date">
                <Input
                  id="sparkasse-date"
                  type="date"
                  value={date}
                  onChange={e => setDate(e.target.value)}
                />
              </Field>
              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-[13px] font-medium text-[#0B0B0C]">
                  {incomingAddable ? 'Received by' : 'Paid by'}
                </span>
                <ChipGroup
                  aria-label={incomingAddable ? 'Received by' : 'Paid by'}
                  value={owner}
                  onChange={setOwner}
                  options={OWNER_OPTIONS}
                />
              </div>

              <FormError>{error}</FormError>
            </>
          )}
        </div>

        <div
          data-testid="sheet-actions"
          className="flex-none border-t border-[#EAEAE7] bg-[#FAFAF9] px-5 pt-3 app-sheet-safe flex flex-col gap-2.5"
        >
          {/* Absent, not disabled, for settlement and read-only incoming. */}
          {addable && (
            <PrimaryButton onClick={() => { void save(); }} disabled={saving}>
              {saving ? 'Speichern…' : 'Hinzufügen'}
            </PrimaryButton>
          )}
          {incomingAddable && (
            <PrimaryButton onClick={() => { void saveIncoming(); }} disabled={saving}>
              {saving ? 'Speichern…' : 'Als Einnahme speichern'}
            </PrimaryButton>
          )}
          <div className="grid grid-cols-2 gap-2.5">
            <GhostButton onClick={onCancel}>Abbrechen</GhostButton>
            <GhostButton onClick={onDismiss}>Verwerfen</GhostButton>
          </div>
        </div>
      </div>
    </>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};
