import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ExpenseOwner } from '../../types';

const pollSparkasse = vi.fn();
const readSparkassePending = vi.fn();
const readSparkasseOwnerStatus = vi.fn();
const resolveSparkasseItem = vi.fn();

vi.mock('../../services/sparkasseCapture', () => ({
  pollSparkasse: (owner?: ExpenseOwner) => pollSparkasse(owner),
  readSparkassePending: () => readSparkassePending(),
  readSparkasseOwnerStatus: (owner: ExpenseOwner) => readSparkasseOwnerStatus(owner),
  readSparkasseStatus: () => readSparkasseOwnerStatus('me'),
  resolveSparkasseItem: (key: string) => resolveSparkasseItem(key),
}));

const isAuthorized = vi.fn();
const authorize = vi.fn();
const readConnectedEmail = vi.fn();
vi.mock('../../services/gmailAuth', () => ({
  isAuthorized: (owner: ExpenseOwner = 'me') => isAuthorized(owner),
  authorize: (owner: ExpenseOwner = 'me') => authorize(owner),
  readConnectedEmail: (owner: ExpenseOwner = 'me') => readConnectedEmail(owner),
}));

import { SparkasseInbox } from '../../components/SparkasseInbox';

const item = (overrides: Record<string, unknown> = {}) => ({
  key: 'gmail:m1#0',
  messageId: 'm1',
  postedAt: 1786027523000,
  possibleDuplicateOf: null,
  owner: 'me' as ExpenseOwner,
  line: {
    kind: 'clean',
    counterparty: 'EDEKA',
    amount: 20,
    raw: 'EDEKA: -20,00 EUR',
  },
  ...overrides,
});

const healthy = {
  authorized: true,
  lastPolledAt: Date.now(),
  lastCaptureAt: Date.now(),
  lastSuspiciousAt: 0,
  lastPollFailedAt: 0,
  pending: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  isAuthorized.mockResolvedValue(true);
  authorize.mockResolvedValue(true);
  readConnectedEmail.mockReturnValue(null);
  readSparkasseOwnerStatus.mockReturnValue(healthy);
  readSparkassePending.mockReturnValue([]);
  pollSparkasse.mockResolvedValue([]);
  resolveSparkasseItem.mockReturnValue([]);
});

describe('SparkasseInbox', () => {
  it('collapses the body but keeps the pending count and the alarm visible', async () => {
    readSparkassePending.mockReturnValue([item()]);
    readSparkasseOwnerStatus.mockImplementation((owner: ExpenseOwner) =>
      owner === 'me' ? { ...healthy, lastPollFailedAt: Date.now() } : healthy,
    );
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={async () => {}} />);

    expect(await screen.findByText(/EDEKA/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Collapse Sparkasse/i }));

    expect(screen.queryByText(/EDEKA/)).not.toBeInTheDocument();
    expect(screen.getByText(/1 offen/)).toBeInTheDocument();
    expect(screen.getByText(/bitte prüfen/)).toBeInTheDocument();
  });

  it('restores the body when expanded again', async () => {
    readSparkassePending.mockReturnValue([item()]);
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={async () => {}} />);

    await user.click(await screen.findByRole('button', { name: /Collapse Sparkasse/i }));
    await user.click(screen.getByRole('button', { name: /Expand Sparkasse/i }));

    expect(await screen.findByText(/EDEKA/)).toBeInTheDocument();
  });

  it('renders nothing when idle and healthy with both accounts connected', () => {
    const { container } = render(<SparkasseInbox onAddExpense={async () => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('lists a clean capture', async () => {
    readSparkassePending.mockReturnValue([item()]);
    render(<SparkasseInbox onAddExpense={async () => {}} />);
    expect(await screen.findByText(/EDEKA/)).toBeInTheDocument();
  });

  it('offers no save control for an incoming item', async () => {
    readSparkassePending.mockReturnValue([
      item({
        line: {
          kind: 'incoming',
          counterparty: 'ARBEITGEBER',
          amount: 2400,
          raw: 'ARBEITGEBER: +2.400,00 EUR',
        },
      }),
    ]);
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={async () => {}} />);

    await user.click(await screen.findByRole('button', { name: /ARBEITGEBER/i }));
    expect(screen.queryByRole('button', { name: /Hinzufügen/i })).not.toBeInTheDocument();
  });

  it('offers no save control for the Advanzia settlement', async () => {
    readSparkassePending.mockReturnValue([
      item({
        line: {
          kind: 'settlement',
          counterparty: 'ADVANZIA BANK S.A.',
          amount: 487.32,
          raw: 'ADVANZIA BANK S.A.: -487,32 EUR',
        },
      }),
    ]);
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={async () => {}} />);

    await user.click(await screen.findByRole('button', { name: /ADVANZIA/i }));
    expect(screen.queryByRole('button', { name: /Hinzufügen/i })).not.toBeInTheDocument();
  });

  it('saves a clean capture through onAddExpense with owner attribution', async () => {
    readSparkassePending.mockReturnValue([item()]);
    const onAddExpense = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={onAddExpense} />);

    await user.click(await screen.findByRole('button', { name: /EDEKA/i }));
    await user.click(screen.getByRole('button', { name: /Hinzufügen/i }));

    await waitFor(() => expect(onAddExpense).toHaveBeenCalledOnce());
    expect(onAddExpense.mock.calls[0][0]).toMatchObject({
      name: 'EDEKA',
      amount: 20,
      owner: 'me',
    });
    expect(resolveSparkasseItem).toHaveBeenCalledWith('gmail:m1#0');
  });

  it('prompts to connect both my Gmail and wife Gmail when neither is authorized', async () => {
    isAuthorized.mockResolvedValue(false);
    readSparkasseOwnerStatus.mockReturnValue({ ...healthy, authorized: false });
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={async () => {}} />);

    expect(await screen.findByText(/Gmail verbinden/i)).toBeInTheDocument();
    const myBtn = screen.getByRole('button', { name: /Connect my Gmail/i });
    const wifeBtn = screen.getByRole('button', { name: /Connect wife's Gmail/i });
    expect(myBtn).toBeInTheDocument();
    expect(wifeBtn).toBeInTheDocument();

    await user.click(wifeBtn);
    expect(authorize).toHaveBeenCalledWith('partner');
  });

  it('shows Connect wife Gmail when me is connected and partner is not yet connected', async () => {
    isAuthorized.mockImplementation(async (owner: ExpenseOwner) => owner === 'me');
    readSparkasseOwnerStatus.mockImplementation((owner: ExpenseOwner) =>
      owner === 'me' ? healthy : { ...healthy, authorized: false, lastPolledAt: 0 },
    );
    readConnectedEmail.mockImplementation((owner: ExpenseOwner) =>
      owner === 'me' ? 'me@gmail.com' : null,
    );
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={async () => {}} />);

    expect(await screen.findByText('me@gmail.com')).toBeInTheDocument();
    const wifeBtn = screen.getByRole('button', { name: /Connect wife's Gmail/i });
    await user.click(wifeBtn);
    expect(authorize).toHaveBeenCalledWith('partner');
  });

  it('shows Partner pill on partner captures and defaults SparkasseReview owner to partner', async () => {
    readSparkassePending.mockReturnValue([
      item({
        key: 'gmail:partner:p1#0',
        owner: 'partner',
        line: {
          kind: 'clean',
          counterparty: 'REWE Partner',
          amount: 34.5,
          raw: 'REWE Partner: -34,50 EUR',
        },
      }),
    ]);
    const onAddExpense = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={onAddExpense} />);

    const rowBtn = await screen.findByRole('button', { name: /REWE Partner/i });
    expect(within(rowBtn).getByText('Partner')).toBeInTheDocument();

    await user.click(rowBtn);
    const dialog = screen.getByRole('dialog', { name: 'Umsatz prüfen' });
    const paidBy = within(dialog).getByRole('group', { name: 'Paid by' });
    expect(within(paidBy).getByRole('button', { name: 'Partner' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(within(dialog).getByRole('button', { name: /Hinzufügen/i }));
    await waitFor(() => expect(onAddExpense).toHaveBeenCalledOnce());
    expect(onAddExpense.mock.calls[0][0]).toMatchObject({
      name: 'REWE Partner',
      amount: 34.5,
      owner: 'partner',
    });
  });

  it('does not poll Gmail when there is no authorization', async () => {
    isAuthorized.mockResolvedValue(false);
    readSparkasseOwnerStatus.mockReturnValue({ ...healthy, authorized: false });
    render(<SparkasseInbox onAddExpense={async () => {}} />);
    await screen.findByText(/Gmail verbinden/i);
    expect(pollSparkasse).not.toHaveBeenCalled();
  });

  it('warns when Kontowecker mail stopped matching', async () => {
    readSparkasseOwnerStatus.mockImplementation((owner: ExpenseOwner) =>
      owner === 'me' ? { ...healthy, lastSuspiciousAt: Date.now() } : healthy,
    );
    render(<SparkasseInbox onAddExpense={async () => {}} />);
    expect(await screen.findByText(/nicht gelesen/i)).toBeInTheDocument();
  });

  it('drops the warning once a capture succeeds after it', async () => {
    readSparkasseOwnerStatus.mockReturnValue({
      ...healthy,
      lastSuspiciousAt: Date.now() - 60_000,
      lastCaptureAt: Date.now(),
    });
    const { container } = render(<SparkasseInbox onAddExpense={async () => {}} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('still warns when a batch poll captured and lost in the same millisecond', async () => {
    const now = Date.now();
    readSparkasseOwnerStatus.mockImplementation((owner: ExpenseOwner) =>
      owner === 'me'
        ? { ...healthy, lastSuspiciousAt: now, lastCaptureAt: now }
        : healthy,
    );
    render(<SparkasseInbox onAddExpense={async () => {}} />);
    expect(await screen.findByText(/nicht gelesen/i)).toBeInTheDocument();
  });

  it('says so when the last poll could not reach Gmail', async () => {
    readSparkasseOwnerStatus.mockImplementation((owner: ExpenseOwner) =>
      owner === 'me' ? { ...healthy, lastPollFailedAt: Date.now() } : healthy,
    );
    render(<SparkasseInbox onAddExpense={async () => {}} />);
    expect(await screen.findByText(/letzte Prüfung ist fehlgeschlagen/i)).toBeInTheDocument();
    expect(screen.getByText(/zuletzt geprüft/i)).toBeInTheDocument();
  });

  it('polls again when the app returns to the foreground', async () => {
    render(<SparkasseInbox onAddExpense={async () => {}} />);
    await waitFor(() => expect(pollSparkasse).toHaveBeenCalledOnce());

    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(() => expect(pollSparkasse).toHaveBeenCalledTimes(2));
  });

  it('keeps rendering when a poll throws instead of wedging', async () => {
    readSparkassePending.mockReturnValue([item()]);
    pollSparkasse.mockRejectedValue(new Error('network unreachable'));
    render(<SparkasseInbox onAddExpense={async () => {}} />);
    expect(await screen.findByText(/EDEKA/)).toBeInTheDocument();
  });

  it('reports a failed Gmail connection instead of doing nothing', async () => {
    isAuthorized.mockResolvedValue(false);
    authorize.mockResolvedValue(false);
    readSparkasseOwnerStatus.mockReturnValue({ ...healthy, authorized: false });
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={async () => {}} />);

    await user.click(await screen.findByRole('button', { name: /Connect my Gmail/i }));
    expect(authorize).toHaveBeenCalledWith('me');
    expect(await screen.findByText(/fehlgeschlagen/i)).toBeInTheDocument();
  });

  it('accepts a comma decimal separator in the edited amount', async () => {
    readSparkassePending.mockReturnValue([item()]);
    const onAddExpense = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<SparkasseInbox onAddExpense={onAddExpense} />);

    await user.click(await screen.findByRole('button', { name: /EDEKA/i }));
    const amount = screen.getByLabelText(/Betrag/i);
    await user.clear(amount);
    await user.type(amount, '12,50');
    await user.click(screen.getByRole('button', { name: /Hinzufügen/i }));

    await waitFor(() => expect(onAddExpense).toHaveBeenCalledOnce());
    expect(onAddExpense.mock.calls[0][0]).toMatchObject({ amount: 12.5 });
  });

  it('approves an incoming GELDEINGANG capture via Als Einnahme speichern when onAddIncoming is provided, while keeping settlement read-only', async () => {
    const incomingItem = item({
      key: 'gmail:inc1#0',
      owner: 'partner',
      line: {
        kind: 'incoming',
        counterparty: 'FINANZAMT',
        amount: 640.5,
        raw: 'GELDEINGANG FINANZAMT: +640,50 EUR',
      },
    });
    const settlementItem = item({
      key: 'gmail:set1#0',
      line: {
        kind: 'settlement',
        counterparty: 'ADVANZIA BANK S.A.',
        amount: 487.32,
        raw: 'ADVANZIA BANK S.A.: -487,32 EUR',
      },
    });
    readSparkassePending.mockReturnValue([incomingItem, settlementItem]);
    resolveSparkasseItem.mockReturnValue([settlementItem]);

    const onAddExpense = vi.fn().mockResolvedValue(undefined);
    const onAddIncoming = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();

    render(
      <SparkasseInbox
        onAddExpense={onAddExpense}
        onAddIncoming={onAddIncoming}
      />,
    );

    const incomingBtn = await screen.findByRole('button', { name: /FINANZAMT/i });
    expect(within(incomingBtn).getByText('Geldeingang')).toBeInTheDocument();
    expect(within(incomingBtn).queryByText('keine Ausgabe')).not.toBeInTheDocument();

    await user.click(incomingBtn);
    const dialog = screen.getByRole('dialog', { name: 'Geldeingang prüfen' });
    expect(within(dialog).getByText(/wird deinem monatlichen Einkommen hinzugefügt/i)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /Hinzufügen/i })).not.toBeInTheDocument();

    const receivedBy = within(dialog).getByRole('group', { name: 'Received by' });
    expect(within(receivedBy).getByRole('button', { name: 'Partner' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await user.click(within(dialog).getByRole('button', { name: 'Als Einnahme speichern' }));

    await waitFor(() => expect(onAddIncoming).toHaveBeenCalledOnce());
    expect(onAddExpense).not.toHaveBeenCalled();
    expect(onAddIncoming.mock.calls[0][0]).toMatchObject({
      name: 'FINANZAMT',
      amount: 640.5,
      source: 'Sparkasse',
      owner: 'partner',
    });
    expect(resolveSparkasseItem).toHaveBeenCalledWith('gmail:inc1#0');

    // Settlement item still has no save control at all
    await user.click(screen.getByRole('button', { name: /ADVANZIA/i }));
    const settlementDialog = screen.getByRole('dialog', { name: 'Nur zur Information' });
    expect(within(settlementDialog).queryByRole('button', { name: /Hinzufügen/i })).not.toBeInTheDocument();
    expect(within(settlementDialog).queryByRole('button', { name: /Als Einnahme speichern/i })).not.toBeInTheDocument();
  });
});
