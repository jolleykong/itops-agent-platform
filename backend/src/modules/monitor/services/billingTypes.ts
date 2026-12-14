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

/** 按数据源汇总（cipipe 0.11.5 by_source） */
export interface BillingBySource {
  source_id: string;
  provider: string;
  account: string;
  region: string;
  currency: string;
  amount: string;
  rows: number;
}

export interface BillingCoverageBySource {
  source_id: string;
  coverage: string;
  currency: string;
  amount: string;
  rows: number;
  percent: number;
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
  bySource: BillingCoverageBySource[];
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
  /** 实际生效的数据源筛选（逗号分隔，空=组织内全部源） */
  source: string | null;
  /** none=未筛选；ok=有数据；empty=源存在但窗口内无账单；unknown=源不存在/无权 */
  sourceStatus: 'none' | 'ok' | 'empty' | 'unknown';
  rows: number;
  amount: string;
  currency: string;
  currencies: BillingCurrencyTotal[];
  bySource: BillingBySource[];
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
  /** cipipe source=：单源或逗号分隔；只在 org 收窄后追加 */
  source?: string;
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
