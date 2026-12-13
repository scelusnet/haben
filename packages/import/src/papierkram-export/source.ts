import type { Cents } from "@haben/core";
import { entpackBudget, unzipBegrenzt } from "../entpack-grenze.ts";
import { mapPapierkramArticles } from "./artikel.ts";
import { mapAngebot, mapLieferschein, mapMahnung } from "./auftraege.ts";
import { bankAccountsInUse, mapPapierkramBankTransactions } from "./bank.ts";
import {
  readAngeboteCsv,
  readBankverbindungenCsv,
  readBelegeCsv,
  readKontakteCsv,
  readKontoumsaetzeCsv,
  readLieferscheineCsv,
  readMahnungenCsv,
  readRechnungenCsv,
  readWarenCsv,
  readZahlungseingaengeCsv,
  readZeiteintraegeCsv,
  type ExpenseCsvRow,
  type InvoiceCsvRow,
} from "./csv.ts";
import { PapierkramExportError } from "./errors.ts";
import { planPapierkramContacts } from "./kontakte.ts";
import { mapExpense, mapInvoice, paymentsForExpense, paymentsForInvoice } from "./map.ts";
import { indexPdfs, isSepaPath, type PapierkramPdfIndex } from "./pdfs.ts";
import type { ImportedTimeResult } from "../zeiten.ts";
import type {
  PapierkramExportArticleResult,
  PapierkramExportDunning,
  PapierkramExportOrder,
  PapierkramExportPaymentRow,
  PapierkramExportPreview,
  PapierkramExportVoucher,
} from "./types.ts";
import { mapPapierkramTimes } from "./zeiten.ts";

const base = (path: string) => path.split(/[\\/]/).pop() ?? path;

function findCsv(files: Record<string, Uint8Array>, names: string[]): { path: string; bytes: Uint8Array } | null {
  const wanted = names.map((n) => n.toLowerCase());
  for (const [path, bytes] of Object.entries(files)) {
    if (path.endsWith("/") || path.endsWith("\\") || isSepaPath(path)) continue;
    const name = base(path).toLowerCase();
    if (wanted.includes(name)) return { path, bytes };
  }
  return null;
}

function unzipPapierkramExport(archive: Uint8Array): Record<string, Uint8Array> {
  if (archive.byteLength === 0) throw new PapierkramExportError("Die Datei ist leer.");
  try {
    return unzipBegrenzt(archive, entpackBudget(archive.length));
  } catch (error) {
    throw new PapierkramExportError(error instanceof Error ? error.message : "ZIP lässt sich nicht entpacken.");
  }
}

function requirePflichtCsv(files: Record<string, Uint8Array>) {
  const kontakte = findCsv(files, ["Kontakte.csv"]);
  const rechnungen = findCsv(files, ["Rechnungen.csv"]);
  const belege = findCsv(files, ["Belege.csv"]);
  const zahlungen = findCsv(files, ["Zahlungseingänge.csv", "Zahlungseingaenge.csv"]);
  const missing = [!kontakte && "Kontakte.csv", !rechnungen && "Rechnungen.csv", !belege && "Belege.csv", !zahlungen && "Zahlungseingänge.csv"].filter(Boolean);
  if (missing.length > 0) {
    throw new PapierkramExportError(`Kein Papierkram-Jahres-Export: es fehlen ${missing.join(", ")}.`);
  }
  return { kontakte: kontakte!, rechnungen: rechnungen!, belege: belege!, zahlungen: zahlungen! };
}

function ordersAndDunningsOf(files: Record<string, Uint8Array>, pdfs: PapierkramPdfIndex, warnings: string[]) {
  const angeboteCsv = findCsv(files, ["Angebote.csv"]);
  const lieferscheineCsv = findCsv(files, ["Lieferscheine.csv"]);
  const mahnungenCsv = findCsv(files, ["Mahnungen.csv"]);
  const orders: PapierkramExportOrder[] = [
    ...(angeboteCsv
      ? readAngeboteCsv(angeboteCsv.bytes).map((row) => {
          if (!row.number) {
            warnings.push("Angebot ohne Nummer übersprungen.");
            return null;
          }
          return mapAngebot(row, pdfs.offers.get(row.number) ?? []);
        })
      : []),
    ...(lieferscheineCsv
      ? readLieferscheineCsv(lieferscheineCsv.bytes).map((row) => {
          if (!row.number) {
            warnings.push("Lieferschein ohne Nummer übersprungen.");
            return null;
          }
          return mapLieferschein(row, pdfs.deliveryNotes.get(row.number) ?? []);
        })
      : []),
  ].filter((o): o is PapierkramExportOrder => o !== null);

  const dunnings: PapierkramExportDunning[] = (mahnungenCsv ? readMahnungenCsv(mahnungenCsv.bytes) : [])
    .map((row) => {
      if (!row.number) {
        warnings.push("Mahnung ohne Nummer übersprungen.");
        return null;
      }
      return mapMahnung(row, pdfs.dunnings.get(row.number) ?? []);
    })
    .filter((d): d is PapierkramExportDunning => d !== null);

  return { orders, dunnings };
}

function vouchersOf(
  invoiceRows: InvoiceCsvRow[],
  expenseRows: ExpenseCsvRow[],
  paymentRows: PapierkramExportPaymentRow[],
  pdfs: PapierkramPdfIndex,
  warnings: string[],
): { vouchers: PapierkramExportVoucher[]; draftsSkipped: number } {
  const draftsSkipped = invoiceRows.filter((row) => row.draft).length;
  const vouchers = [
    ...invoiceRows
      .filter((row) => !row.draft)
      .map((row) => {
        if (!row.number) {
          warnings.push("Rechnung ohne Nummer übersprungen.");
          return null;
        }
        return mapInvoice(row, paymentsForInvoice(paymentRows, row.number), pdfs.invoices.get(row.number) ?? []);
      }),
    ...expenseRows.map((row) => {
      if (!row.number) {
        warnings.push("Beleg ohne Nummer übersprungen.");
        return null;
      }
      return mapExpense(row, paymentsForExpense(paymentRows, row.number), pdfs.expenses.get(row.number) ?? []);
    }),
  ].filter((v): v is PapierkramExportVoucher => v !== null);
  return { vouchers, draftsSkipped };
}

function appendPreviewWarnings(
  warnings: string[],
  vouchers: PapierkramExportVoucher[],
  orders: PapierkramExportOrder[],
  dunnings: PapierkramExportDunning[],
  paymentRows: PapierkramExportPaymentRow[],
  times: ImportedTimeResult[],
  articles: PapierkramExportArticleResult[],
): { withFile: number; withoutFile: number } {
  const withFile =
    vouchers.filter((v) => v.files.length > 0).length + orders.filter((o) => o.files.length > 0).length + dunnings.filter((d) => d.files.length > 0).length;
  const withoutFile = vouchers.length + orders.length + dunnings.length - withFile;
  if (withoutFile > 0) warnings.push(`${withoutFile} Beleg(e)/Dokument(e) ohne zugeordnetes PDF.`);
  const orphanPayments = paymentRows.filter((row) => {
    if (row.invoiceNumber) return !vouchers.some((v) => v.kind === "invoice" && v.voucher.number === row.invoiceNumber);
    if (row.expenseNumber) return !vouchers.some((v) => v.kind === "expense" && v.voucher.number === row.expenseNumber);
    return true;
  });
  if (orphanPayments.length > 0) {
    warnings.push(`${orphanPayments.length} Zahlungszeile(n) ohne passenden Beleg oder Rechnung.`);
  }
  if (times.some((t) => t.ok)) {
    warnings.push("Zeiteinträge: Im CSV ist nicht erkennbar, ob eine Zeit schon abgerechnet war; solche Einträge können als offen unter Leistungen landen.");
  }
  const failedTimes = times.filter((t) => !t.ok).length;
  if (failedTimes > 0) warnings.push(`${failedTimes} Zeiteintrag/Zeiteinträge nicht übernehmbar (Dauer oder Datum).`);
  const failedArticles = articles.filter((a) => !a.ok).length;
  if (failedArticles > 0) warnings.push(`${failedArticles} Artikel nicht übernehmbar.`);
  return { withFile, withoutFile };
}

/**
 * Liest einen Papierkram-Jahres-Export (ZIP mit CSVs und PDFs).
 * Erkennung: Kontakte.csv, Rechnungen.csv, Belege.csv und Zahlungseingänge.csv irgendwo im ZIP.
 */
export function readPapierkramExport(archive: Uint8Array): PapierkramExportPreview {
  const files = unzipPapierkramExport(archive);
  const pflicht = requirePflichtCsv(files);
  const contacts = readKontakteCsv(pflicht.kontakte.bytes).filter((c) => c.name);
  const contactPlan = planPapierkramContacts(contacts);
  const invoiceRows = readRechnungenCsv(pflicht.rechnungen.bytes);
  const expenseRows = readBelegeCsv(pflicht.belege.bytes);
  const paymentRows = readZahlungseingaengeCsv(pflicht.zahlungen.bytes);
  const bankCsv = findCsv(files, ["Bankverbindungen.csv"]);
  const umsatzCsv = findCsv(files, ["Kontoumsätze.csv", "Kontoumsaetze.csv"]);
  const bankAccounts = bankCsv ? readBankverbindungenCsv(bankCsv.bytes) : [];
  const bankTransactions = mapPapierkramBankTransactions(umsatzCsv ? readKontoumsaetzeCsv(umsatzCsv.bytes) : [], bankAccounts);
  const zeitCsv = findCsv(files, ["Zeiteinträge.csv", "Zeiteintraege.csv"]);
  const warenCsv = findCsv(files, ["Waren_oder_Dienstleistungen.csv"]);
  const times = zeitCsv ? mapPapierkramTimes(readZeiteintraegeCsv(zeitCsv.bytes)) : [];
  const articles = warenCsv ? mapPapierkramArticles(readWarenCsv(warenCsv.bytes)) : [];
  const pdfs = indexPdfs(files);
  const warnings = [...pdfs.warnings, ...contactPlan.warnings];
  const { orders, dunnings } = ordersAndDunningsOf(files, pdfs, warnings);
  const { vouchers, draftsSkipped } = vouchersOf(invoiceRows, expenseRows, paymentRows, pdfs, warnings);
  const { withFile, withoutFile } = appendPreviewWarnings(warnings, vouchers, orders, dunnings, paymentRows, times, articles);
  const invoiceGross: Cents = vouchers.filter((v) => v.kind === "invoice").reduce((sum, v) => sum + v.voucher.gross, 0);
  const expenseGross: Cents = vouchers.filter((v) => v.kind === "expense").reduce((sum, v) => sum + Math.abs(v.voucher.gross), 0);
  const paymentsGross: Cents = paymentRows.reduce((sum, row) => sum + row.amount, 0);
  return {
    contacts,
    contactsPlanned: contactPlan.planned.length,
    vouchers,
    paymentRows,
    bankAccounts,
    bankTransactions,
    times,
    articles,
    orders,
    dunnings,
    draftsSkipped,
    withFile,
    withoutFile,
    invoiceGross,
    expenseGross,
    paymentsGross,
    warnings,
  };
}

/** Kurzfassung für die Oberfläche und die Gegenprobe */
export function papierkramExportSummary(preview: PapierkramExportPreview) {
  return {
    contacts: preview.contactsPlanned,
    invoices: preview.vouchers.filter((v) => v.kind === "invoice").length,
    expenses: preview.vouchers.filter((v) => v.kind === "expense").length,
    paymentRows: preview.paymentRows.length,
    bankTransactions: preview.bankTransactions.length,
    bankAccounts: Math.max(preview.bankAccounts.length, bankAccountsInUse(preview.bankTransactions)),
    times: preview.times.filter((t) => t.ok).length,
    timesFailed: preview.times.filter((t) => !t.ok).length,
    articles: preview.articles.filter((a) => a.ok).length,
    articlesFailed: preview.articles.filter((a) => !a.ok).length,
    offers: preview.orders.filter((o) => o.kind === "AN").length,
    deliveryNotes: preview.orders.filter((o) => o.kind === "LI").length,
    dunnings: preview.dunnings.length,
    draftsSkipped: preview.draftsSkipped,
    withFile: preview.withFile,
    withoutFile: preview.withoutFile,
    invoiceGross: preview.invoiceGross,
    expenseGross: preview.expenseGross,
    paymentsGross: preview.paymentsGross,
    warnings: preview.warnings,
  };
}
