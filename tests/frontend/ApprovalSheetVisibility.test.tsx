import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SparkasseReview } from '../../components/SparkasseReview';
import { Expenses } from '../../components/Expenses';
import type { SparkasseItem } from '../../services/sparkasseCapture';

vi.mock('../../services/sparkasseCapture', () => ({
  pollSparkasse: vi.fn().mockResolvedValue([]),
  readSparkassePending: vi.fn().mockReturnValue([]),
  readSparkasseOwnerStatus: vi.fn().mockReturnValue({
    authorized: true,
    lastPolledAt: Date.now(),
    lastCaptureAt: Date.now(),
    lastSuspiciousAt: 0,
    lastPollFailedAt: 0,
    pending: 0,
  }),
  resolveSparkasseItem: vi.fn().mockReturnValue([]),
}));

vi.mock('../../services/gmailAuth', () => ({
  isAuthorized: vi.fn().mockResolvedValue(true),
  authorize: vi.fn().mockResolvedValue(true),
  readConnectedEmail: vi.fn().mockReturnValue('me@example.com'),
}));

vi.mock('../../services/householdGmail', () => ({
  hasSupabaseSession: vi.fn().mockResolvedValue(false),
  getGmailConnections: vi.fn().mockResolvedValue([]),
  getPendingGmailCaptures: vi.fn().mockResolvedValue([]),
  syncGmail: vi.fn(),
  confirmGmailCapture: vi.fn(),
  dismissGmailCapture: vi.fn(),
  isHouseholdCaptureAddable: vi.fn().mockReturnValue(true),
}));

const sampleItem: SparkasseItem = {
  key: 'gmail:m1#0',
  messageId: 'm1',
  postedAt: 1786027523000,
  possibleDuplicateOf: null,
  owner: 'me',
  line: {
    kind: 'clean',
    counterparty: 'Schmitz',
    amount: 1500,
    raw: 'Schmitz: -1.500,00 EUR',
  },
};

describe('Approval sheet visibility and portal layering', () => {
  it('portals SparkasseReview to document.body above main and pins approval actions', () => {
    const { container } = render(
      <main data-testid="shell-main">
        <SparkasseReview
          item={sampleItem}
          onCancel={() => {}}
          onDismiss={() => {}}
          onConfirm={async () => {}}
        />
      </main>,
    );

    const main = container.querySelector('[data-testid="shell-main"]')!;
    const dialog = screen.getByRole('dialog', { name: 'Umsatz prüfen' });

    expect(main.contains(dialog)).toBe(false);
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.className).toContain('z-50');
    expect(dialog.className).toContain('overflow-hidden');

    const actions = within(dialog).getByTestId('sheet-actions');
    expect(actions.className).toContain('flex-none');
    expect(actions.className).toContain('app-sheet-safe');
    expect(within(actions).getByRole('button', { name: 'Hinzufügen' })).toBeInTheDocument();
    expect(within(actions).getByRole('button', { name: 'Abbrechen' })).toBeInTheDocument();
    expect(within(actions).getByRole('button', { name: 'Verwerfen' })).toBeInTheDocument();
  });

  it('portals the Log expense sheet to document.body with pinned Save footer', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <main data-testid="shell-main">
        <Expenses
          expenses={[]}
          setExpenses={() => {}}
          income={{ salaryMe: 4000, salaryPartner: 0 }}
          setIncome={() => {}}
        />
      </main>,
    );

    await user.click(screen.getByRole('button', { name: /log expense/i }));

    const main = container.querySelector('[data-testid="shell-main"]')!;
    const dialog = screen.getByRole('dialog', { name: 'Log expense' });

    expect(main.contains(dialog)).toBe(false);
    expect(dialog.parentElement).toBe(document.body);
    const actions = within(dialog).getByTestId('sheet-actions');
    expect(within(actions).getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});
