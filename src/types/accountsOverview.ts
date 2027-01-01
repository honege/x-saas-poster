export interface AccountOverviewItem {
  id: string;
  handle: string;
  displayName?: string | null;
  createdAt?: string | null;
  isActive: boolean;
  normalPostEnabled: boolean;
  postingApiProvider: string;
  pendingStockCount: number;
  totalStockCount?: number;
  nextScheduledAt: string | null;
  nextJobType: string | null;
  latestSuccessPost: {
    postId: string;
    postUrl: string;
    postedAt: string;
    contentPreview: string;
    postType: string;
  } | null;
}

export interface AccountsOverviewResponse {
  success: true;
  isSystemDispatchEnabled: boolean;
  summary: {
    totalAccounts: number;
    autoPostOnCount: number;
    autoPostOffCount: number;
    totalPendingStocks: number;
    totalStocks?: number;
  };
  accounts: AccountOverviewItem[];
}
