"use client";

import React from "react";
import { ChevronDown } from "lucide-react";
import { useAccount, XAccountSummary } from "@/components/AccountContext";
import { formatAccountLabel } from "@/lib/accountLabel";

type Props = {
  accounts?: XAccountSummary[];
  selectedAccountId?: string;
  onSelectAccount?: (accountId: string) => void;
  label?: string;
  className?: string;
  rightSlot?: React.ReactNode;
};

/**
 * Compact dropdown Account Switcher matching Auto-Threads `AccountSwitcherBar.tsx`.
 * Keeps upper screen area minimal even with 8, 20, or 30+ accounts.
 */
export function AccountSwitcherBar({
  accounts: propAccounts,
  selectedAccountId: propSelectedId,
  onSelectAccount,
  label = "アカウント切り替え",
  className = "",
  rightSlot,
}: Props) {
  const {
    accounts: contextAccounts,
    selectedAccountId: contextSelectedId,
    setSelectedAccountId,
  } = useAccount();

  const accounts = propAccounts && propAccounts.length > 0 ? propAccounts : contextAccounts;
  const activeId = propSelectedId || contextSelectedId || accounts[0]?.id || "";

  if (!accounts || accounts.length === 0) return null;

  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const id = e.target.value;
    if (!id) return;
    if (onSelectAccount) {
      onSelectAccount(id);
    } else {
      setSelectedAccountId(id);
    }
  };

  return (
    <div className={`at-switcher-bar ${className}`}>
      <label htmlFor="xd-account-switcher" className="at-switcher-label">
        {label}
      </label>
      <div className="at-switcher-select-wrap">
        <select
          id="xd-account-switcher"
          value={activeId}
          onChange={handleChange}
          aria-label={label}
          className="at-switcher-select"
        >
          {accounts.map((acc) => {
            const labelText = formatAccountLabel(acc);
            const statusDot = acc.normalPostEnabled ? "● " : "";
            return (
              <option key={acc.id} value={acc.id}>
                {statusDot}
                {labelText}
              </option>
            );
          })}
        </select>
        <ChevronDown
          size={16}
          style={{
            position: "absolute",
            right: "11px",
            top: "50%",
            transform: "translateY(-50%)",
            color: "#9ca3af",
            pointerEvents: "none",
          }}
        />
      </div>
      {rightSlot}
    </div>
  );
}
