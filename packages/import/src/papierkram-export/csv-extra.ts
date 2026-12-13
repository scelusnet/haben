import type { Cents } from "@haben/core";
import { amountOf, cell, dateOf, indexOf, recordOf, requireColumn, rowsOf } from "./csv.ts";
import type { PapierkramBankAccount, PapierkramExportBankRow, PapierkramExportTimeRow } from "./types.ts";

/**
 * Liest Bankverbindungen.csv. ID-Spalte optional (#3026): fehlt sie, gilt zuerst die Kontonummer
 * (wenn gesetzt), sonst die 1-basierte Zeilennummer — damit Name/IBAN an Umsätze mit passender
 * `Bankverbindung-ID` hängen.
 */
export function readBankverbindungenCsv(bytes: Uint8Array): PapierkramBankAccount[] {
  const { header, rows } = rowsOf(bytes, "Bankverbindungen.csv");
  const name = requireColumn(header, ["Name"], "Bankverbindungen.csv");
  const id = indexOf(header, ["ID", "Bankverbindung-ID", "Bankverbindung ID"]);
  const kontonummer = indexOf(header, ["Kontonummer"]);
  const iban = indexOf(header, ["IBAN"]);
  const bic = indexOf(header, ["BIC"]);
  return rows.map((row, index) => {
    const fromId = id >= 0 ? cell(row, id) : "";
    const fromKonto = kontonummer >= 0 ? cell(row, kontonummer) : "";
    return {
      id: fromId || fromKonto || String(index + 1),
      name: cell(row, name),
      iban: iban >= 0 ? cell(row, iban) : "",
      bic: bic >= 0 ? cell(row, bic) : "",
      raw: recordOf(header, row),
    };
  });
}

/** Liest Zeiteinträge.csv (auch ohne Umlaut im Dateinamen) */
export function readZeiteintraegeCsv(bytes: Uint8Array): PapierkramExportTimeRow[] {
  const { header, rows } = rowsOf(bytes, "Zeiteinträge.csv");
  const date = requireColumn(header, ["Datum"], "Zeiteinträge.csv");
  const begin = indexOf(header, ["Beginn"]);
  const end = indexOf(header, ["Ende"]);
  const duration = requireColumn(header, ["Dauer (hh:mm)", "Dauer"], "Zeiteinträge.csv");
  const billableDuration = indexOf(header, ["Dauer (abrechenbar) (hh:mm)", "Dauer (abrechenbar)"]);
  const nonBillable = indexOf(header, ["Nicht-Abrechenbar", "Nicht abrechenbar"]);
  const customer = requireColumn(header, ["Kunde"], "Zeiteinträge.csv");
  const project = indexOf(header, ["Projekt"]);
  const task = indexOf(header, ["Aufgabe"]);
  const service = indexOf(header, ["Dienstleistung"]);
  const hourlyRate = indexOf(header, ["Preis pro Stunde"]);
  const comment = indexOf(header, ["Kommentar"]);
  return rows.map((row, i) => {
    const where = `Zeiteinträge.csv Zeile ${i + 2}`;
    return {
      date: dateOf(cell(row, date), where, true)!,
      begin: begin >= 0 ? cell(row, begin) : "",
      end: end >= 0 ? cell(row, end) : "",
      duration: cell(row, duration),
      billableDuration: billableDuration >= 0 ? cell(row, billableDuration) : "",
      nonBillable: nonBillable >= 0 && /^(ja|yes|true|1)$/i.test(cell(row, nonBillable)),
      customer: cell(row, customer),
      project: project >= 0 ? cell(row, project) : "",
      task: task >= 0 ? cell(row, task) : "",
      service: service >= 0 ? cell(row, service) : "",
      hourlyRate: hourlyRate >= 0 ? cell(row, hourlyRate) : "",
      comment: comment >= 0 ? cell(row, comment) : "",
      raw: recordOf(header, row),
    };
  });
}

/** Rohzeilen aus Waren_oder_Dienstleistungen.csv */
export interface WarenCsvRow {
  name: string;
  number: string;
  detail: string;
  unit: string;
  net: string;
  taxRate: string;
  raw: Record<string, string>;
}

/** Liest Waren_oder_Dienstleistungen.csv */
export function readWarenCsv(bytes: Uint8Array): WarenCsvRow[] {
  const { header, rows } = rowsOf(bytes, "Waren_oder_Dienstleistungen.csv");
  const name = requireColumn(header, ["Name"], "Waren_oder_Dienstleistungen.csv");
  const number = indexOf(header, ["Artikelnummer"]);
  const detail = indexOf(header, ["Beschreibung"]);
  const unit = indexOf(header, ["Einheitbezeichnung Einzel", "Einheit"]);
  const net = requireColumn(header, ["Netto-Preis", "Nettopreis", "Netto"], "Waren_oder_Dienstleistungen.csv");
  const taxRate = requireColumn(header, ["USt.-Satz", "USt.-Satz.", "USt-Satz", "Steuersatz"], "Waren_oder_Dienstleistungen.csv");
  return rows.map((row) => ({
    name: cell(row, name),
    number: number >= 0 ? cell(row, number) : "",
    detail: detail >= 0 ? cell(row, detail) : "",
    unit: unit >= 0 ? cell(row, unit) : "",
    net: cell(row, net),
    taxRate: cell(row, taxRate),
    raw: recordOf(header, row),
  }));
}

export interface AngebotCsvRow {
  number: string;
  subject: string;
  customer: string;
  customerNumber: string;
  date: string;
  sentDate: string | null;
  status: string;
  typ: string;
  net: Cents;
  tax: Cents;
  gross: Cents;
  note: string;
  raw: Record<string, string>;
}

/** Liest Angebote.csv */
export function readAngeboteCsv(bytes: Uint8Array): AngebotCsvRow[] {
  const { header, rows } = rowsOf(bytes, "Angebote.csv");
  const number = requireColumn(header, ["Angebots-Nr.", "Angebots-Nr", "Angebotsnr."], "Angebote.csv");
  const subject = indexOf(header, ["Betreff"]);
  const customer = requireColumn(header, ["Kunde"], "Angebote.csv");
  const customerNumber = indexOf(header, ["Kundennummer"]);
  const date = requireColumn(header, ["Datum"], "Angebote.csv");
  const sent = indexOf(header, ["Sendungsdatum"]);
  const status = requireColumn(header, ["Status"], "Angebote.csv");
  const typ = indexOf(header, ["Typ"]);
  const net = requireColumn(header, ["Netto"], "Angebote.csv");
  const tax = requireColumn(header, ["USt.", "USt"], "Angebote.csv");
  const gross = requireColumn(header, ["Brutto"], "Angebote.csv");
  const note = indexOf(header, ["Notiz"]);
  return rows.map((row, i) => {
    const where = `Angebote.csv Zeile ${i + 2}`;
    return {
      number: cell(row, number),
      subject: subject >= 0 ? cell(row, subject) : "",
      customer: cell(row, customer),
      customerNumber: customerNumber >= 0 ? cell(row, customerNumber) : "",
      date: dateOf(cell(row, date), where, true)!,
      sentDate: sent >= 0 ? dateOf(cell(row, sent), where, false) : null,
      status: cell(row, status),
      typ: typ >= 0 ? cell(row, typ) : "Angebot",
      net: amountOf(cell(row, net), where),
      tax: amountOf(cell(row, tax), where),
      gross: amountOf(cell(row, gross), where),
      note: note >= 0 ? cell(row, note) : "",
      raw: recordOf(header, row),
    };
  });
}

export interface LieferscheinCsvRow {
  number: string;
  subject: string;
  customer: string;
  customerNumber: string;
  date: string;
  sentDate: string | null;
  status: string;
  raw: Record<string, string>;
}

/** Liest Lieferscheine.csv (ohne Beträge) */
export function readLieferscheineCsv(bytes: Uint8Array): LieferscheinCsvRow[] {
  const { header, rows } = rowsOf(bytes, "Lieferscheine.csv");
  const number = requireColumn(header, ["Lieferschein-Nr.", "Lieferschein-Nr", "Lieferscheinnr."], "Lieferscheine.csv");
  const subject = indexOf(header, ["Betreff"]);
  const customer = requireColumn(header, ["Kunde"], "Lieferscheine.csv");
  const customerNumber = indexOf(header, ["Kundennummer"]);
  const date = requireColumn(header, ["Datum"], "Lieferscheine.csv");
  const sent = indexOf(header, ["Sendungsdatum"]);
  const status = requireColumn(header, ["Status"], "Lieferscheine.csv");
  return rows.map((row, i) => {
    const where = `Lieferscheine.csv Zeile ${i + 2}`;
    return {
      number: cell(row, number),
      subject: subject >= 0 ? cell(row, subject) : "",
      customer: cell(row, customer),
      customerNumber: customerNumber >= 0 ? cell(row, customerNumber) : "",
      date: dateOf(cell(row, date), where, true)!,
      sentDate: sent >= 0 ? dateOf(cell(row, sent), where, false) : null,
      status: cell(row, status),
      raw: recordOf(header, row),
    };
  });
}

export interface MahnungCsvRow {
  number: string;
  subject: string;
  level: string;
  customer: string;
  customerNumber: string;
  invoiceNumber: string;
  invoiceDate: string | null;
  invoiceDue: string | null;
  invoiceAmount: string;
  date: string;
  dueDate: string | null;
  sentDate: string | null;
  status: string;
  raw: Record<string, string>;
}

/** Liest Mahnungen.csv (gemischte Datums-/Betragsformate) */
export function readMahnungenCsv(bytes: Uint8Array): MahnungCsvRow[] {
  const { header, rows } = rowsOf(bytes, "Mahnungen.csv");
  const number = requireColumn(header, ["Mahnungs-Nr.", "Mahnungs-Nr", "Mahnungsnr."], "Mahnungen.csv");
  const subject = indexOf(header, ["Betreff"]);
  const level = indexOf(header, ["Level"]);
  const customer = requireColumn(header, ["Kunde"], "Mahnungen.csv");
  const customerNumber = indexOf(header, ["Kundennummer"]);
  const invoiceNumber = indexOf(header, ["Rechnungsnummer"]);
  const invoiceDate = indexOf(header, ["Rechnungsdatum"]);
  const invoiceDue = indexOf(header, ["Rechnungsfirst", "Rechnungsfrist"]);
  const invoiceAmount = indexOf(header, ["Rechnungsbetrag"]);
  const date = requireColumn(header, ["Datum"], "Mahnungen.csv");
  const dueDate = indexOf(header, ["Fälligkeitsdatum"]);
  const sent = indexOf(header, ["Sendungsdatum"]);
  const status = requireColumn(header, ["Status"], "Mahnungen.csv");
  return rows.map((row, i) => {
    const where = `Mahnungen.csv Zeile ${i + 2}`;
    return {
      number: cell(row, number),
      subject: subject >= 0 ? cell(row, subject) : "",
      level: level >= 0 ? cell(row, level) : "",
      customer: cell(row, customer),
      customerNumber: customerNumber >= 0 ? cell(row, customerNumber) : "",
      invoiceNumber: invoiceNumber >= 0 ? cell(row, invoiceNumber) : "",
      invoiceDate: invoiceDate >= 0 ? dateOf(cell(row, invoiceDate), where, false) : null,
      invoiceDue: invoiceDue >= 0 ? dateOf(cell(row, invoiceDue), where, false) : null,
      invoiceAmount: invoiceAmount >= 0 ? cell(row, invoiceAmount) : "",
      date: dateOf(cell(row, date), where, true)!,
      dueDate: dueDate >= 0 ? dateOf(cell(row, dueDate), where, false) : null,
      sentDate: sent >= 0 ? dateOf(cell(row, sent), where, false) : null,
      status: cell(row, status),
      raw: recordOf(header, row),
    };
  });
}

/** Liest Kontoumsätze.csv (auch ohne Umlaut im Dateinamen) */
export function readKontoumsaetzeCsv(bytes: Uint8Array): PapierkramExportBankRow[] {
  const { header, rows } = rowsOf(bytes, "Kontoumsätze.csv");
  const status = requireColumn(header, ["Status"], "Kontoumsätze.csv");
  const amount = requireColumn(header, ["Zahlungswert"], "Kontoumsätze.csv");
  const currency = requireColumn(header, ["Zahlungswährung", "Zahlungswaehrung"], "Kontoumsätze.csv");
  const cancelled = indexOf(header, ["Storniert"]);
  const instref = indexOf(header, ["Instref"]);
  const purpose = indexOf(header, ["Verwendungszweck"]);
  const counterpartyName = indexOf(header, ["Absender-Name"]);
  const counterpartyIban = indexOf(header, ["Absender-IBAN"]);
  const accountId = requireColumn(header, ["Bankverbindung-ID", "Bankverbindung ID"], "Kontoumsätze.csv");
  const date = requireColumn(header, ["Buchungsdatum"], "Kontoumsätze.csv");
  const valueDate = indexOf(header, ["Valuta"]);
  const balanceAt = indexOf(header, ["Saldo-Zeitpunkt"]);
  const importedAt = indexOf(header, ["Importierungsdatum"]);
  return rows.map((row, i) => {
    const where = `Kontoumsätze.csv Zeile ${i + 2}`;
    return {
      status: cell(row, status),
      amount: amountOf(cell(row, amount), where),
      currency: cell(row, currency) || "EUR",
      cancelled: cancelled >= 0 && /^(ja|yes|true|1)$/i.test(cell(row, cancelled)),
      instref: instref >= 0 ? cell(row, instref) : "",
      purpose: purpose >= 0 ? cell(row, purpose) : "",
      counterpartyName: counterpartyName >= 0 ? cell(row, counterpartyName) : "",
      counterpartyIban: counterpartyIban >= 0 ? cell(row, counterpartyIban) : "",
      accountId: cell(row, accountId),
      date: dateOf(cell(row, date), where, true)!,
      valueDate: valueDate >= 0 ? dateOf(cell(row, valueDate), where, false) : null,
      balanceAt: balanceAt >= 0 ? cell(row, balanceAt) : "",
      importedAt: importedAt >= 0 ? cell(row, importedAt) : "",
      raw: recordOf(header, row),
    };
  });
}
