/** 账单读模型类型（2026-12-11） */

export interface BillingGapTop {
  resource_id: string;
  product_code: string;
  product_name: string;
  amount: string;
  org_id: string;
}

export interface BillingGapsSection {
  available: boolean;
  reason: string | null;
  amount: string;
  count: number;
  truncated: boolean;
  top: BillingGapTop[];
}

export interface BillingCurrencyTotal {
  currency: string;
  amount: string;
  rows: number;
}

export interface BillingCoverageBucket {
  key: string;
  amount: string;
  rows: number;
  percent: number;
}

export interface BillingCoverageSection {
  available: boolean;
  reason: string | null;
  totalAmount: string;
  currency: string;
  buckets: BillingCoverageBucket[];
}

export interface BillingResult {
  available: boolean;
  reason: string | null;
  generatedAt: string;
  cached: boolean;
  scope: { mode: 'all' | 'org'; orgId?: string };
  from: string | null;
  to: string | null;
  org: string | null;
  rows: number;
  amount: string;
  currency: string;
  currencies: BillingCurrencyTotal[];
  by_org: Array<Record<string, unknown>>;
  by_product: Array<Record<string, unknown>>;
  by_date: Array<Record<string, unknown>>;
  coverage: BillingCoverageSection;
  gaps: BillingGapsSection;
  warnings: string[];
}

export interface BillingQuery {
  org?: string;
  from?: string;
  to?: string;
  force?: boolean;
}

export interface BillingFactItem {
  resource_id: string;
  product_code: string;
  product_name: string;
  amount: string;
  rows: number;
  period_from: string;
  period_to: string;
}

export interface BillingFactsResult {
  available: boolean;
  reason: string | null;
  warning: string | null;
  product_code: string;
  total: number;
  truncated: boolean;
  items: BillingFactItem[];
}
