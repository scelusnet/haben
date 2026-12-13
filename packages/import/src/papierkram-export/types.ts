import type { Cents } from "@haben/core";
import type { ImportedPayments, LegacyVoucher } from "../lexoffice/map.ts";
import type { ImportedTimeResult } from "../zeiten.ts";

/** Kontaktzeile aus Kontakte.csv */
export interface PapierkramExportContact {
  name: string;
  art: "kunde" | "lieferant" | "beide" | "unbekannt";
  nummer: string;
  strasse: string;
  plz: string;
  ort: string;
  land: string;
  email: string;
  telefon: string;
  ustId: string;
  iban: string;
  notiz: string;
  raw: Record<string, string>;
}

/** Eine Zahlungszeile aus Zahlungseingänge.csv */
export interface PapierkramExportPaymentRow {
  booking: string;
  customerNumber: string;
  invoiceNumber: string;
  expenseNumber: string;
  date: string;
  amount: Cents;
  raw: Record<string, string>;
}

export interface PapierkramExportFile {
  path: string;
  filename: string;
  bytes: Uint8Array;
  role: "pdf" | "anhang";
}

/** Gemappter Beleg mit Zahlungen und Dateien */
export interface PapierkramExportVoucher {
  kind: "invoice" | "expense";
  voucher: LegacyVoucher;
  payment: ImportedPayments;
  files: PapierkramExportFile[];
  raw: Record<string, unknown>;
}

/** Eine Bankverbindung aus Bankverbindungen.csv (ID-Spalte optional) */
export interface PapierkramBankAccount {
  id: string;
  name: string;
  iban: string;
  bic: string;
  raw: Record<string, string>;
}

/** Rohzeile aus Kontoumsätze.csv vor dem Archiv-Mapping */
export interface PapierkramExportBankRow {
  status: string;
  amount: Cents;
  currency: string;
  cancelled: boolean;
  instref: string;
  purpose: string;
  counterpartyName: string;
  counterpartyIban: string;
  accountId: string;
  date: string;
  valueDate: string | null;
  balanceAt: string;
  importedAt: string;
  raw: Record<string, string>;
}

/** Archivzeile für legacy_bank_transactions (wie sevDesk-Bankumsätze) */
export interface PapierkramBankTransaction {
  externalId: string;
  accountId: string;
  accountName: string | null;
  accountIban: string | null;
  accountKind: "bank" | "paypal" | "offline";
  currency: string;
  date: string;
  valueDate: string | null;
  fee: Cents | null;
  amount: Cents;
  status: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  purpose: string | null;
  transferId: string | null;
  raw: Record<string, string>;
}

/** Rohzeile aus Zeiteinträge.csv vor dem Mapping auf ImportedTime */
export interface PapierkramExportTimeRow {
  date: string;
  begin: string;
  end: string;
  duration: string;
  billableDuration: string;
  nonBillable: boolean;
  customer: string;
  project: string;
  task: string;
  service: string;
  hourlyRate: string;
  comment: string;
  raw: Record<string, string>;
}

/** Artikelzeile aus Waren_oder_Dienstleistungen.csv nach Mapping */
export interface PapierkramExportArticle {
  number: string;
  description: string;
  detail: string;
  unit: string;
  unitPrice: Cents;
  taxRate: 0 | 700 | 1900;
  priceIncludesTax: boolean;
  note: string;
}

export type PapierkramExportArticleResult = { ok: true; article: PapierkramExportArticle } | { ok: false; label: string; reason: string };

/** Auftragsdokument aus Angebote.csv oder Lieferscheine.csv (Archiv, kein Umsatz) */
export interface PapierkramExportOrder {
  kind: "AN" | "LI";
  externalId: string;
  number: string;
  date: string;
  status: string;
  contactName: string;
  contactNumber: string;
  subject: string;
  net: Cents | null;
  tax: Cents | null;
  gross: Cents | null;
  files: PapierkramExportFile[];
  raw: Record<string, string>;
}

/** Mahnung aus Mahnungen.csv (Archiv, keine Forderung) */
export interface PapierkramExportDunning {
  externalId: string;
  number: string;
  date: string;
  dueDate: string | null;
  sentDate: string | null;
  status: string;
  level: number | null;
  contactName: string;
  contactNumber: string;
  /** Kennung der gemahnten Rechnung: papierkram-export/invoice/<Nr.> */
  invoiceExternalId: string | null;
  total: Cents | null;
  files: PapierkramExportFile[];
  raw: Record<string, string>;
}

export interface PapierkramExportPreview {
  contacts: PapierkramExportContact[];
  /** Kontakte nach Nummern-Vorrang und Rollen-Merge (#3024), für die Vorschau-Zahl */
  contactsPlanned: number;
  vouchers: PapierkramExportVoucher[];
  paymentRows: PapierkramExportPaymentRow[];
  bankAccounts: PapierkramBankAccount[];
  bankTransactions: PapierkramBankTransaction[];
  /** Gemappte Zeiteinträge (ok und Fehler), Quelle für Vorschau und Import */
  times: ImportedTimeResult[];
  /** Gemappte Artikel (ok und Fehler) */
  articles: PapierkramExportArticleResult[];
  orders: PapierkramExportOrder[];
  dunnings: PapierkramExportDunning[];
  draftsSkipped: number;
  withFile: number;
  withoutFile: number;
  invoiceGross: Cents;
  expenseGross: Cents;
  paymentsGross: Cents;
  warnings: string[];
}
