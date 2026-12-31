"use client";

import React, { createContext, useContext, useEffect, useState, useCallback } from "react";

export type XAccountSummary = {
  id: string;
  handle: string;
  displayName?: string | null;
  isActive?: boolean;
  normalPostEnabled?: boolean;
  dailyPostCount?: number;
  dailyApiLimit?: number;
  hasCredentials?: boolean;
  autoReplyEnabled?: boolean;
};

type AccountContextType = {
  accounts: XAccountSummary[];
  selectedAccountId: string | null;
  selectedAccount: XAccountSummary | null;
  setSelectedAccountId: (id: string | null) => void;
  updateAccountState: (id: string, partial: Partial<XAccountSummary>) => void;
  refreshAccounts: () => Promise<void>;
  loading: boolean;
};

const AccountContext = createContext<AccountContextType>({
  accounts: [],
  selectedAccountId: null,
  selectedAccount: null,
  setSelectedAccountId: () => {},
  updateAccountState: () => {},
  refreshAccounts: async () => {},
  loading: true,
});

export const useAccount = () => useContext(AccountContext);

const STORAGE_KEY = "x_driver_selected_account_id";

export function AccountProvider({
  children,
  initialAccounts = [],
}: {
  children: React.ReactNode;
  initialAccounts?: XAccountSummary[];
}) {
  const [accounts, setAccounts] = useState<XAccountSummary[]>(initialAccounts);
  const [selectedAccountId, setSelectedAccountIdState] = useState<string | null>(null);
  const [loading, setLoading] = useState(initialAccounts.length === 0);
  const isInitializedRef = React.useRef(false);

  const fetchAccounts = useCallback(async () => {
    try {
      const res = await fetch("/api/accounts");
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          const mapped: XAccountSummary[] = data.map((a: any) => ({
            id: a.id,
            handle: a.handle,
            displayName: typeof a.displayName === "string" && a.displayName.trim() !== "" ? a.displayName.trim() : null,
            isActive: Boolean(a.isActive),
            normalPostEnabled: Boolean(a.normalPostEnabled),
            dailyPostCount: a.dailyPostCount ?? 0,
            dailyApiLimit: a.dailyApiLimit ?? 45,
            hasCredentials: Boolean(a.hasCredentials ?? (a.hasApiKey && a.hasAccessToken) ?? (a.apiKey && a.accessToken)),
            autoReplyEnabled: Boolean(a.autoReplyEnabled),
          }));
          setAccounts(mapped);
          return mapped;
        }
      }
    } catch (err) {
      console.error("[AccountContext] Failed to fetch accounts:", err);
    } finally {
      setLoading(false);
    }
    return null;
  }, []);

  // Initialize selection once from initialAccounts or localStorage
  useEffect(() => {
    if (isInitializedRef.current) return;
    isInitializedRef.current = true;

    const initializeSelection = (list: XAccountSummary[]) => {
      if (list.length === 0) {
        setSelectedAccountIdState(null);
        return;
      }

      let storedId: string | null = null;
      try {
        storedId = localStorage.getItem(STORAGE_KEY);
      } catch (e) {
        // localStorage unavailable in some browser modes
      }

      if (storedId && list.some((a) => a.id === storedId)) {
        setSelectedAccountIdState(storedId);
      } else {
        // Default to first account
        const firstId = list[0].id;
        setSelectedAccountIdState(firstId);
        try {
          localStorage.setItem(STORAGE_KEY, firstId);
        } catch (e) {}
      }
    };

    if (initialAccounts.length > 0) {
      setAccounts(initialAccounts);
      initializeSelection(initialAccounts);
      setLoading(false);
    } else {
      fetchAccounts().then((fetched) => {
        if (fetched) {
          initializeSelection(fetched);
        }
      });
    }
  }, [initialAccounts, fetchAccounts]);

  const setSelectedAccountId = useCallback(
    (id: string | null) => {
      setSelectedAccountIdState(id);
      // Non-blocking localStorage persistence (never blocks React main thread)
      if (typeof window !== "undefined") {
        setTimeout(() => {
          try {
            if (id) {
              localStorage.setItem(STORAGE_KEY, id);
            } else {
              localStorage.removeItem(STORAGE_KEY);
            }
          } catch (e) {}
        }, 0);
      }
    },
    []
  );

  const refreshAccounts = useCallback(async () => {
    setLoading(true);
    const updated = await fetchAccounts();
    if (updated && updated.length > 0) {
      // If currently selected account was deleted or invalid, fallback to first
      setSelectedAccountIdState((prev) => {
        if (prev && updated.some((a) => a.id === prev)) {
          return prev;
        }
        const fallback = updated[0].id;
        try {
          localStorage.setItem(STORAGE_KEY, fallback);
        } catch (e) {}
        return fallback;
      });
    } else if (updated && updated.length === 0) {
      setSelectedAccountIdState(null);
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch (e) {}
    }
  }, [fetchAccounts]);

  const updateAccountState = useCallback((id: string, partial: Partial<XAccountSummary>) => {
    setAccounts((prev) =>
      prev.map((acc) => (acc.id === id ? { ...acc, ...partial } : acc))
    );
  }, []);

  const selectedAccount =
    accounts.find((a) => a.id === selectedAccountId) || (accounts.length > 0 ? accounts[0] : null);

  return (
    <AccountContext.Provider
      value={{
        accounts,
        selectedAccountId,
        selectedAccount,
        setSelectedAccountId,
        updateAccountState,
        refreshAccounts,
        loading,
      }}
    >
      {children}
    </AccountContext.Provider>
  );
}
