import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  Expense,
  PortfolioAsset,
  Stock,
  IncomeState,
  InvestmentState,
  SavingsGoal,
  FIREState,
  NetWorthState,
  EmergencyFundState,
  Loan,
} from '../../types';

const {
  isNativePlatform,
  generateIntegrationToken,
  getIntegrationTokens,
  getGmailConnections,
  startGmailOAuth,
  disconnectGmail,
  syncGmail,
  nativeAuthorize,
  nativeIsAuthorized,
  nativeReadConnectedEmail,
  nativeRevoke,
  pollSparkasse,
  readSparkasseOwnerStatus,
} = vi.hoisted(() => ({
  isNativePlatform: vi.fn(() => false),
  generateIntegrationToken: vi.fn().mockResolvedValue('ff_live_abc123'),
  getIntegrationTokens: vi.fn().mockResolvedValue([]),
  getGmailConnections: vi.fn().mockResolvedValue({ configured: true, connections: [] }),
  startGmailOAuth: vi.fn().mockResolvedValue({
    auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
    owner: 'partner',
  }),
  disconnectGmail: vi.fn().mockResolvedValue(undefined),
  syncGmail: vi.fn().mockResolvedValue({
    synced: 1,
    new_captures: 2,
    failed_owners: [],
    connections: [],
  }),
  nativeAuthorize: vi.fn().mockResolvedValue(true),
  nativeIsAuthorized: vi.fn().mockResolvedValue(false),
  nativeReadConnectedEmail: vi.fn().mockReturnValue(null),
  nativeRevoke: vi.fn().mockResolvedValue(undefined),
  pollSparkasse: vi.fn().mockResolvedValue([]),
  readSparkasseOwnerStatus: vi.fn().mockReturnValue({
    authorized: false,
    lastPolledAt: 0,
    lastCaptureAt: 0,
    lastSuspiciousAt: 0,
    lastPollFailedAt: 0,
    pending: 0,
  }),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform },
  registerPlugin: vi.fn(() => ({})),
}));

vi.mock('../../services/supabaseService', () => ({
  pushToCloud: vi.fn().mockResolvedValue(true),
  pullFromCloud: vi.fn().mockResolvedValue({ data: {}, deletedExpenseIds: [], updatedAt: null }),
  isNetworkError: () => false,
  generateIntegrationToken,
  getIntegrationTokens,
  revokeIntegrationToken: vi.fn(),
}));

vi.mock('../../services/householdGmail', () => ({
  getGmailConnections,
  startGmailOAuth,
  disconnectGmail,
  syncGmail,
}));

vi.mock('../../services/gmailAuth', () => ({
  authorize: nativeAuthorize,
  isAuthorized: nativeIsAuthorized,
  readConnectedEmail: nativeReadConnectedEmail,
  revoke: nativeRevoke,
}));

vi.mock('../../services/sparkasseCapture', () => ({
  pollSparkasse,
  readSparkasseOwnerStatus,
}));

import { DataManagement } from '../../components/DataManagement';

const noop = () => {};

const baseProps = {
  expenses: [] as Expense[],
  portfolio: [] as PortfolioAsset[],
  stocks: [] as Stock[],
  income: { salaryMe: 0, salaryPartner: 0 } as IncomeState,
  investment: {} as InvestmentState,
  goal: {} as SavingsGoal,
  fire: {} as FIREState,
  netWorthData: {} as NetWorthState,
  emergencyFund: { targetAmount: 0, currentAmount: 0 } as EmergencyFundState,
  loans: [] as Loan[],
  userId: 'user-1',
  accountEmail: 'a@example.com',
  lastSyncedAt: null,
  setExpenses: noop,
  setPortfolio: noop,
  setStocks: noop,
  setIncome: noop,
  setInvestment: noop,
  setGoal: noop,
  setFire: noop,
  setNetWorthData: noop,
  setEmergencyFund: noop,
  setLoans: noop,
  onLogout: noop,
};

beforeEach(() => {
  isNativePlatform.mockReset().mockReturnValue(false);
  generateIntegrationToken.mockClear();
  getIntegrationTokens.mockClear().mockResolvedValue([]);
  getGmailConnections.mockClear().mockResolvedValue({ configured: true, connections: [] });
  startGmailOAuth.mockClear().mockResolvedValue({
    auth_url: 'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
    owner: 'partner',
  });
  disconnectGmail.mockClear().mockResolvedValue(undefined);
  syncGmail.mockClear().mockResolvedValue({
    synced: 1,
    new_captures: 2,
    failed_owners: [],
    connections: [],
  });
  nativeAuthorize.mockReset().mockResolvedValue(true);
  nativeIsAuthorized.mockReset().mockResolvedValue(false);
  nativeReadConnectedEmail.mockReset().mockReturnValue(null);
  nativeRevoke.mockReset().mockResolvedValue(undefined);
  pollSparkasse.mockReset().mockResolvedValue([]);
  readSparkasseOwnerStatus.mockReset().mockReturnValue({
    authorized: false,
    lastPolledAt: 0,
    lastCaptureAt: 0,
    lastSuspiciousAt: 0,
    lastPollFailedAt: 0,
    pending: 0,
  });
});

describe('DataManagement — integration tokens', () => {
  it('generates a plain read token by default', async () => {
    const user = userEvent.setup();
    render(<DataManagement {...baseProps} />);

    await user.click(await screen.findByRole('button', { name: /generate token/i }));

    await waitFor(() =>
      expect(generateIntegrationToken).toHaveBeenCalledWith('user-1', 'Life OS Integration', 'read'),
    );
  });

  it('generates a read_write token named for Hermes when "Can edit loans & stocks" is checked', async () => {
    const user = userEvent.setup();
    render(<DataManagement {...baseProps} />);

    await user.click(screen.getByRole('checkbox', { name: /can edit loans/i }));
    await user.click(screen.getByRole('button', { name: /generate token/i }));

    await waitFor(() =>
      expect(generateIntegrationToken).toHaveBeenCalledWith(
        'user-1',
        'Hermes (loans & stocks)',
        'read_write',
      ),
    );
  });

  it('shows a "can edit" badge next to a read_write token', async () => {
    getIntegrationTokens.mockResolvedValue([
      {
        id: 't1',
        token_name: 'Hermes (loans & stocks)',
        created_at: '2026-01-01T00:00:00Z',
        scope: 'read_write',
      },
      {
        id: 't2',
        token_name: 'Life OS Integration',
        created_at: '2026-01-01T00:00:00Z',
        scope: 'read',
      },
    ]);

    render(<DataManagement {...baseProps} />);

    expect(await screen.findByText('can edit')).toBeInTheDocument();
    expect(screen.getAllByText('can edit')).toHaveLength(1);
  });
});

describe('DataManagement — Connected Gmail Inboxes (web)', () => {
  it('shows setup env vars when backend Gmail OAuth is unconfigured', async () => {
    getGmailConnections.mockResolvedValue({ configured: false, connections: [] });
    render(<DataManagement {...baseProps} />);

    expect(await screen.findByText(/GOOGLE_OAUTH_CLIENT_ID/)).toBeInTheDocument();
    expect(screen.getByText(/GMAIL_TOKEN_ENCRYPTION_KEY/)).toBeInTheDocument();
  });

  it('copies a partner OAuth link without return_to and supports disconnecting a connected inbox', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    getGmailConnections.mockResolvedValue({
      configured: true,
      connections: [
        {
          owner: 'me',
          email: 'me@gmail.com',
          last_polled_at: '2026-12-01T09:00:00Z',
          last_capture_at: null,
          last_suspicious_at: null,
          last_poll_failed_at: null,
        },
      ],
    });

    render(<DataManagement {...baseProps} />);

    expect(await screen.findByText(/me@gmail\.com/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /copy link for partner/i }));
    await waitFor(() => expect(startGmailOAuth).toHaveBeenCalledWith('partner'));
    expect(writeText).toHaveBeenCalledWith(
      'https://accounts.google.com/o/oauth2/v2/auth?state=abc',
    );
    expect(await screen.findByText('Copied!')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /disconnect/i }));
    await waitFor(() => expect(disconnectGmail).toHaveBeenCalledWith('me'));
    await waitFor(() => expect(screen.queryByText(/me@gmail\.com/)).not.toBeInTheDocument());
  });
});

describe('DataManagement — Connected Gmail Inboxes (mobile native)', () => {
  it('connects, syncs, and disconnects partner Gmail on native mobile', async () => {
    const user = userEvent.setup();
    isNativePlatform.mockReturnValue(true);

    let partnerConnected = false;
    nativeIsAuthorized.mockImplementation(async (owner: string) =>
      owner === 'partner' ? partnerConnected : false,
    );
    nativeReadConnectedEmail.mockImplementation((owner: string) =>
      owner === 'partner' && partnerConnected ? 'wife@gmail.com' : null,
    );
    nativeAuthorize.mockImplementation(async (owner: string) => {
      if (owner === 'partner') partnerConnected = true;
      return true;
    });
    nativeRevoke.mockImplementation(async (owner: string) => {
      if (owner === 'partner') partnerConnected = false;
    });

    render(<DataManagement {...baseProps} />);

    expect(screen.getByText('My Gmail (Mobile)')).toBeInTheDocument();
    expect(screen.getByText("Wife's Gmail (Mobile)")).toBeInTheDocument();
    expect(getGmailConnections).not.toHaveBeenCalled();

    const partnerSlot = screen.getByTestId('native-gmail-slot-partner');
    await user.click(within(partnerSlot).getByRole('button', { name: /^connect$/i }));

    await waitFor(() => expect(nativeAuthorize).toHaveBeenCalledWith('partner'));
    expect(await within(partnerSlot).findByText(/wife@gmail\.com/)).toBeInTheDocument();

    await user.click(within(partnerSlot).getByRole('button', { name: /sync now/i }));
    await waitFor(() => expect(pollSparkasse).toHaveBeenCalledWith('partner'));

    await user.click(within(partnerSlot).getByRole('button', { name: /disconnect/i }));
    await waitFor(() => expect(nativeRevoke).toHaveBeenCalledWith('partner'));
    await waitFor(() =>
      expect(within(partnerSlot).queryByText(/wife@gmail\.com/)).not.toBeInTheDocument(),
    );
  });
});
