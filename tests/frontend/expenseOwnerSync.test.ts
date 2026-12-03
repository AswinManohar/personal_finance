/**
 * Sync-layer `owner` ('me' | 'partner') handling — services/supabaseService.ts.
 *
 * Covers round-trip persistence of `owner`, defaulting absent/invalid values
 * to `'me'`, and single-rung graceful fallback when a pre-migration database
 * lacks the `owner` column (preserving both `is_subscription` and `date`).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Expense, ExpenseCategory } from '../../types';

type Row = Record<string, any>;

const db = {
  tables: new Map<string, Row[]>(),
  failures: new Map<string, { code: string; message: string; times?: number }>(),
  log: [] as { table: string; op: string; values?: any; selectArg?: string }[],
};

const tableRows = (name: string): Row[] => {
  if (!db.tables.has(name)) db.tables.set(name, []);
  return db.tables.get(name)!;
};

class FakeBuilder {
  private op = 'select';
  private values: any;
  private filters: { kind: 'eq' | 'in'; col: string; val: any }[] = [];
  private selectArg?: string;
  private limitN?: number;

  constructor(private table: string) {}

  select(arg?: string) { this.selectArg = arg; return this; }
  eq(col: string, val: any) { this.filters.push({ kind: 'eq', col, val }); return this; }
  in(col: string, val: any[]) { this.filters.push({ kind: 'in', col, val }); return this; }
  order() { return this; }
  limit(n: number) { this.limitN = n; return this; }
  insert(rows: any) { this.op = 'insert'; this.values = rows; return this; }
  update(values: any) { this.op = 'update'; this.values = values; return this; }
  upsert(rows: any, _opts?: any) { this.op = 'upsert'; this.values = rows; return this; }
  delete() { this.op = 'delete'; return this; }

  private matches(row: Row): boolean {
    return this.filters.every(f => {
      const actual = row[f.col];
      if (f.kind === 'in') return (f.val as any[]).includes(actual);
      if (typeof f.val === 'boolean') return Boolean(actual) === f.val;
      return actual === f.val;
    });
  }

  private result(): { data: any; error: any } {
    db.log.push({ table: this.table, op: this.op, values: this.values, selectArg: this.selectArg });

    const key = `${this.table}.${this.op}`;
    const failure = db.failures.get(key);
    if (failure) {
      const remaining = failure.times ?? 1;
      if (remaining <= 1) db.failures.delete(key);
      else db.failures.set(key, { ...failure, times: remaining - 1 });
      return { data: null, error: { code: failure.code, message: failure.message } };
    }

    const rows = tableRows(this.table);

    if (this.op === 'upsert') {
      const batch = Array.isArray(this.values) ? this.values : [this.values];
      for (const rec of batch) {
        const existing = rows.find(r => r.id === rec.id);
        if (existing) Object.assign(existing, rec);
        else rows.push({ ...rec });
      }
      return { data: batch, error: null };
    }

    if (this.op === 'select') {
      const project = (r: Row): Row => {
        if (!this.selectArg || this.selectArg.includes('*')) return { ...r };
        const cols = this.selectArg.split(',').map(c => c.trim());
        return Object.fromEntries(cols.filter(c => c in r).map(c => [c, r[c]]));
      };
      let matched = rows.filter(r => this.matches(r)).map(project);
      if (this.limitN !== undefined) matched = matched.slice(0, this.limitN);
      return { data: matched, error: null };
    }

    return { data: [], error: null };
  }

  then(resolve: (v: any) => void) { resolve(this.result()); }
}

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (table: string) => new FakeBuilder(table),
    auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
  }),
}));

const { pushToCloud, pullFromCloud } = await import('../../services/supabaseService');

const USER = 'owner-sync-user';

const expense = (id: string, over: Partial<Expense> = {}): Expense => ({
  id,
  name: `e-${id}`,
  amount: 25,
  category: ExpenseCategory.FOOD,
  isRecurring: false,
  date: '2026-12-01',
  ...over,
});

const cloudRow = (id: string, over: Row = {}): Row => ({
  id,
  user_key: USER,
  name: `e-${id}`,
  amount: 25,
  category: 'Food',
  vendor: null,
  is_recurring: true,
  recurring_frequency: 'monthly',
  is_subscription: true,
  is_essential: false,
  created_at: '2026-12-01T00:00:00+00:00',
  date: '2026-12-01',
  deleted: false,
  ...over,
});

beforeEach(() => {
  db.tables = new Map();
  db.failures = new Map();
  db.log = [];
});

describe('expense owner round-trip', () => {
  it('pushes and pulls both me and partner owners verbatim', async () => {
    await pushToCloud(USER, {
      expenses: [
        expense('mine', { owner: 'me' }),
        expense('hers', { owner: 'partner' }),
        expense('unset'),
      ],
    });

    const stored = Object.fromEntries(tableRows('user_expenses').map(r => [r.id, r]));
    expect(stored.mine.owner).toBe('me');
    expect(stored.hers.owner).toBe('partner');
    expect(stored.unset.owner).toBe('me');

    const { data } = await pullFromCloud(USER);
    const pulled = Object.fromEntries(data.expenses.map((e: Expense) => [e.id, e]));
    expect(pulled.mine.owner).toBe('me');
    expect(pulled.hers.owner).toBe('partner');
    expect(pulled.unset.owner).toBe('me');
  });

  it('defaults null, absent, or unexpected owner values to me on pull', async () => {
    tableRows('user_expenses').push(
      cloudRow('absent'),
      cloudRow('null-owner', { owner: null }),
      cloudRow('unexpected', { owner: 'other' }),
      cloudRow('partner-row', { owner: 'partner' }),
    );

    const { data } = await pullFromCloud(USER);
    const byId = Object.fromEntries(data.expenses.map((e: Expense) => [e.id, e.owner]));
    expect(byId).toEqual({
      absent: 'me',
      'null-owner': 'me',
      unexpected: 'me',
      'partner-row': 'partner',
    });
  });
});

describe('missing owner column fallback', () => {
  it('sheds only owner on select 42703/PGRST204, keeping is_subscription and date', async () => {
    tableRows('user_expenses').push(
      cloudRow('sub', { date: '2026-11-15', is_subscription: true, owner: 'partner' }),
    );
    db.failures.set('user_expenses.select', {
      code: 'PGRST204',
      message: "Could not find the 'owner' column of 'user_expenses' in the schema cache",
    });

    const { data } = await pullFromCloud(USER);
    expect(data.expenses).toHaveLength(1);
    expect(data.expenses[0].date).toBe('2026-11-15');
    expect(data.expenses[0].isSubscription).toBe(true);
    expect(data.expenses[0].owner).toBe('me');
  });

  it('sheds only owner on upsert 42703, keeping is_subscription and date', async () => {
    db.failures.set('user_expenses.upsert', {
      code: '42703',
      message: 'column "owner" does not exist',
    });

    await pushToCloud(USER, {
      expenses: [
        expense('a', {
          date: '2026-11-20',
          isRecurring: true,
          isSubscription: false,
          owner: 'partner',
        }),
      ],
    });

    const [row] = tableRows('user_expenses');
    expect(row.name).toBe('e-a');
    expect(row.owner).toBeUndefined();
    expect(row.is_subscription).toBe(false);
    expect(row.date).toBe('2026-11-20');
  });
});
