import { createHash } from "node:crypto";
import { isValidIban, type Cents } from "@haben/core";
import { normalizeIban, normalizeText } from "../text.ts";
import type { PapierkramBankAccount, PapierkramBankTransaction, PapierkramExportBankRow } from "./types.ts";

export type { PapierkramBankAccount, PapierkramBankTransaction };

function text(value: string | null | undefined): string | null {
  const t = normalizeText(value ?? "");
  return t === "" ? null : t;
}

function accountKind(account: PapierkramBankAccount | undefined): PapierkramBankTransaction["accountKind"] {
  const name = (account?.name ?? "").toLowerCase();
  if (name.includes("paypal")) return "paypal";
  if (name.includes("sumup") || name.includes("kasse") || name.includes("bar")) return "offline";
  return "bank";
}

/** Ohne Instref: Fingerprint inkl. Zeilenindex, damit identische CSV-Zeilen nicht zusammenfallen (#3026). */
function externalIdOf(row: PapierkramExportBankRow, rowIndex: number): string {
  const instref = text(row.instref);
  if (instref) return instref;
  return createHash("sha256")
    .update(
      [
        row.accountId,
        row.date,
        String(row.amount),
        row.purpose,
        row.counterpartyName,
        row.counterpartyIban,
        row.balanceAt,
        row.importedAt,
        row.status,
        String(rowIndex),
      ].join("|"),
      "utf8",
    )
    .digest("hex");
}

/**
 * Bildet Kontoumsätze auf Archivzeilen ab (wie sevDesk → legacy_bank_transactions).
 * Status `imported`, `discarded` und `cleared` landen alle im Archiv (#3026).
 * Kontoname/IBAN aus `Bankverbindungen.csv` über die ID (oder Kontonummer / Zeilenindex ohne ID-Spalte).
 */
export function mapPapierkramBankTransactions(rows: PapierkramExportBankRow[], accounts: PapierkramBankAccount[]): PapierkramBankTransaction[] {
  const byId = new Map(accounts.filter((a) => a.id).map((a) => [a.id, a]));
  const seen = new Set<string>();
  const out: PapierkramBankTransaction[] = [];
  for (const [rowIndex, row] of rows.entries()) {
    if (!row.accountId || !row.date) continue;
    const externalId = externalIdOf(row, rowIndex);
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    const account = byId.get(row.accountId);
    const counterIban = normalizeIban(row.counterpartyIban || undefined) ?? null;
    const accountIban = normalizeIban(account?.iban || undefined) ?? null;
    out.push({
      externalId,
      accountId: row.accountId,
      accountName: text(account?.name) ?? (row.accountId ? `Konto ${row.accountId}` : null),
      accountIban,
      accountKind: accountKind(account),
      currency: (row.currency || "EUR").toUpperCase(),
      date: row.date,
      valueDate: row.valueDate,
      fee: null,
      amount: row.amount,
      status: row.status || "unknown",
      counterpartyName: text(row.counterpartyName),
      counterpartyIban: counterIban && isValidIban(counterIban) ? counterIban : null,
      purpose: text(row.purpose),
      transferId: null,
      raw: row.raw,
    });
  }
  return out.sort((a, b) => a.accountId.localeCompare(b.accountId) || a.date.localeCompare(b.date) || a.externalId.localeCompare(b.externalId));
}

export function bankAccountsInUse(transactions: PapierkramBankTransaction[]): number {
  return new Set(transactions.map((t) => t.accountId)).size;
}

export function bankGross(transactions: PapierkramBankTransaction[]): Cents {
  const total: Cents = transactions.reduce((sum, t) => sum + t.amount, 0);
  return total;
}
