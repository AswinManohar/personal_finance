import React, { useCallback, useEffect, useState } from 'react';
import { Mail } from 'lucide-react';
import { Expense, ExpenseOwner, IncomingEntry } from '../types';
import { isAddable } from '../utils/sparkasseEmail';
import { authorize, isAuthorized, readConnectedEmail } from '../services/gmailAuth';
import {
  pollSparkasse,
  readSparkasseOwnerStatus,
  readSparkassePending,
  resolveSparkasseItem,
  type SparkasseItem,
  type SparkasseStatus,
} from '../services/sparkasseCapture';
import { SparkasseReview } from './SparkasseReview';
import { CollapseToggle, GhostButton, Pill } from './ui';

const relativeTime = (epochMs: number): string => {
  const minutes = Math.floor((Date.now() - epochMs) / 60000);
  if (minutes < 1) return 'gerade eben';
  if (minutes < 60) return `vor ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `vor ${hours} h`;
  return `vor ${Math.floor(hours / 24)} d`;
};

const amountLabel = (item: SparkasseItem): string =>
  item.line.amount === null
    ? '—'
    : `${item.line.kind === 'incoming' ? '+' : '−'}${item.line.amount.toFixed(2)} €`;

const isSuspiciousStatus = (status: SparkasseStatus): boolean =>
  status.lastSuspiciousAt > 0 && status.lastSuspiciousAt >= status.lastCaptureAt;

export const SparkasseInbox: React.FC<{
  onAddExpense: (expense: Expense) => Promise<void>;
  onAddIncoming?: (entry: IncomingEntry) => Promise<void>;
}> = ({ onAddExpense, onAddIncoming }) => {
  const [pending, setPending] = useState<SparkasseItem[]>(() => readSparkassePending());
  const [meStatus, setMeStatus] = useState<SparkasseStatus>(() =>
    readSparkasseOwnerStatus('me'),
  );
  const [partnerStatus, setPartnerStatus] = useState<SparkasseStatus>(() =>
    readSparkasseOwnerStatus('partner'),
  );
  const [meEmail, setMeEmail] = useState<string | null>(() => readConnectedEmail('me'));
  const [partnerEmail, setPartnerEmail] = useState<string | null>(() =>
    readConnectedEmail('partner'),
  );
  const [reviewing, setReviewing] = useState<SparkasseItem | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  const refresh = useCallback(async () => {
    let meAuthorized = false;
    let partnerAuthorized = false;
    try {
      [meAuthorized, partnerAuthorized] = await Promise.all([
        isAuthorized('me'),
        isAuthorized('partner'),
      ]);
      if (meAuthorized || partnerAuthorized) {
        await pollSparkasse();
      }
    } catch {
      // Swallowed deliberately: the status below carries the failure.
    }
    setPending(readSparkassePending());
    setMeStatus({ ...readSparkasseOwnerStatus('me'), authorized: meAuthorized });
    setPartnerStatus({ ...readSparkasseOwnerStatus('partner'), authorized: partnerAuthorized });
    setMeEmail(readConnectedEmail('me'));
    setPartnerEmail(readConnectedEmail('partner'));
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [refresh]);

  const connect = async (owner: ExpenseOwner) => {
    let granted = false;
    try {
      granted = await authorize(owner);
    } catch {
      granted = false;
    }
    setAuthError(
      granted ? null : 'Verbindung zu Gmail fehlgeschlagen. Bitte erneut versuchen.',
    );
    if (granted) await refresh();
  };

  const dismiss = (key: string) => {
    setPending(resolveSparkasseItem(key));
    setReviewing(null);
  };

  const confirm = async (item: SparkasseItem, expense: Expense) => {
    await onAddExpense(expense);
    setPending(resolveSparkasseItem(item.key));
    setReviewing(null);
  };

  const confirmIncoming = async (item: SparkasseItem, entry: IncomingEntry) => {
    if (!onAddIncoming) return;
    await onAddIncoming(entry);
    setPending(resolveSparkasseItem(item.key));
    setReviewing(null);
  };

  const suspicious = isSuspiciousStatus(meStatus) || isSuspiciousStatus(partnerStatus);
  const pollFailed = meStatus.lastPollFailedAt > 0 || partnerStatus.lastPollFailedAt > 0;
  const anyAuthorized = meStatus.authorized || partnerStatus.authorized;
  const bothAuthorized = meStatus.authorized && partnerStatus.authorized;
  const lastPolledAt = Math.max(meStatus.lastPolledAt, partnerStatus.lastPolledAt);
  const needsAttention = !anyAuthorized || suspicious || pollFailed;

  if (pending.length === 0 && !needsAttention && bothAuthorized) return null;

  return (
    <>
      <div className="bg-white border border-[#EAEAE7] rounded-[14px] px-4 py-3.5 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Mail size={15} className="text-[#0B0B0C] flex-none" aria-hidden="true" />
            <h2 className="m-0 text-[14px] font-medium tracking-[-0.01em] text-[#0B0B0C] truncate">
              Sparkasse
            </h2>
          </div>
          <span className="flex items-center gap-2 min-w-0">
            {collapsed ? (
              <>
                {pending.length > 0 && <Pill tone="neutral">{pending.length} offen</Pill>}
                {needsAttention && <Pill tone="negative">bitte prüfen</Pill>}
              </>
            ) : (
              lastPolledAt > 0 && (
                <span className="font-mono text-[11px] text-[#A1A1AA] truncate">
                  zuletzt geprüft {relativeTime(lastPolledAt)}
                </span>
              )
            )}
            <CollapseToggle
              collapsed={collapsed}
              onClick={() => setCollapsed(v => !v)}
              label="Sparkasse"
            />
          </span>
        </div>

        {!collapsed && (
          <>
            {!anyAuthorized && (
              <p className="text-[12px] text-[#71717A] m-0">
                Gmail verbinden, um Umsätze automatisch zu erfassen.
              </p>
            )}

            {(anyAuthorized || !bothAuthorized) && (
              <div className="flex flex-wrap items-center gap-2">
                {meStatus.authorized ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] bg-[#F5F5F3] border border-[#EAEAE7] text-[12px] text-[#71717A] max-w-full">
                    <Pill tone="neutral">Me</Pill>
                    <span className="truncate max-w-[180px]">{meEmail ?? 'Connected'}</span>
                  </span>
                ) : (
                  <GhostButton
                    size="sm"
                    type="button"
                    onClick={() => {
                      void connect('me');
                    }}
                    className="!h-9 !px-3 !text-[12px]"
                  >
                    Connect my Gmail
                  </GhostButton>
                )}

                {partnerStatus.authorized ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[8px] bg-[#F5F5F3] border border-[#EAEAE7] text-[12px] text-[#71717A] max-w-full">
                    <Pill tone="tertiary">Partner</Pill>
                    <span className="truncate max-w-[180px]">
                      {partnerEmail ?? 'Connected'}
                    </span>
                  </span>
                ) : (
                  <GhostButton
                    size="sm"
                    type="button"
                    onClick={() => {
                      void connect('partner');
                    }}
                    className="!h-9 !px-3 !text-[12px]"
                  >
                    Connect wife&apos;s Gmail
                  </GhostButton>
                )}
              </div>
            )}

            {authError && (
              <span className="text-[12px] font-medium text-[#DC2626]">{authError}</span>
            )}

            {pollFailed && (
              <div className="p-3 rounded-[10px] bg-[rgba(220,38,38,0.06)] border border-[rgba(220,38,38,0.16)]">
                <span className="text-[12px] text-[#DC2626]">
                  Die letzte Prüfung ist fehlgeschlagen — es werden zurzeit keine Umsätze erfasst.
                </span>
              </div>
            )}

            {suspicious && (
              <div className="p-3 rounded-[10px] bg-[rgba(220,38,38,0.06)] border border-[rgba(220,38,38,0.16)]">
                <span className="text-[12px] text-[#DC2626]">
                  Eine Kontowecker-Mail wurde nicht gelesen — der Wortlaut hat sich
                  möglicherweise geändert.
                </span>
              </div>
            )}

            {pending.length > 0 && (
              <div className="flex flex-col border-t border-[#F0F0ED]">
                {pending.map((item, i) => (
                  <div
                    key={item.key}
                    className={`flex items-center justify-between gap-3 py-2.5 ${
                      i < pending.length - 1 ? 'border-b border-[#F0F0ED]' : ''
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setReviewing(item)}
                      className="flex flex-col gap-1 min-w-0 flex-1 text-left bg-transparent border-0 cursor-pointer p-0"
                    >
                      <span className="text-[14px] font-medium text-[#0B0B0C] truncate">
                        {item.line.counterparty}
                      </span>
                      <span className="flex gap-1 flex-wrap items-center">
                        {item.owner === 'partner' && <Pill tone="tertiary">Partner</Pill>}
                        <Pill tone="neutral">{relativeTime(item.postedAt)}</Pill>
                        {item.line.kind === 'incoming' && (
                          <Pill tone="positive">Geldeingang</Pill>
                        )}
                        {item.line.kind === 'settlement' && (
                          <Pill tone="tertiary">Kartenabrechnung</Pill>
                        )}
                        {item.line.kind === 'flagged' && (
                          <Pill tone="negative">bitte prüfen</Pill>
                        )}
                        {!isAddable(item.line.kind) &&
                          !(item.line.kind === 'incoming' && onAddIncoming) && (
                            <Pill tone="neutral">keine Ausgabe</Pill>
                          )}
                      </span>
                    </button>
                    <span className="text-[14px] font-medium tabular-nums text-[#0B0B0C] flex-none">
                      {amountLabel(item)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {reviewing && (
        <SparkasseReview
          item={reviewing}
          onCancel={() => setReviewing(null)}
          onDismiss={() => dismiss(reviewing.key)}
          onConfirm={expense => confirm(reviewing, expense)}
          onAddIncoming={
            onAddIncoming ? entry => confirmIncoming(reviewing, entry) : undefined
          }
        />
      )}
    </>
  );
};
