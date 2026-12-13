import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { dunningAmountOf, mapAngebot, mapLieferschein, mapMahnung } from "./auftraege.ts";
import { mapPapierkramArticles } from "./artikel.ts";
import { mapPapierkramBankTransactions } from "./bank.ts";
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
} from "./csv.ts";
import { PapierkramExportError } from "./errors.ts";
import { matchDeliveryNotePdf, matchDunningPdf, matchExpensePdf, matchInvoicePdf, matchOfferPdf } from "./pdfs.ts";
import { papierkramExportSummary, readPapierkramExport } from "./source.ts";
import { mapPapierkramTimes, minutesOfHhMm } from "./zeiten.ts";

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), "../../test-fixtures/papierkram-export");
const fixture = (name: string) => readFileSync(join(fixtureDir, name));

function sampleZip(extra: Record<string, Uint8Array> = {}): Uint8Array {
  return zipSync({
    "CSVs/Kontakte.csv": fixture("Kontakte.csv"),
    "CSVs/Rechnungen.csv": fixture("Rechnungen.csv"),
    "CSVs/Belege.csv": fixture("Belege.csv"),
    "CSVs/Zahlungseingaenge.csv": fixture("Zahlungseingaenge.csv"),
    "CSVs/Bankverbindungen.csv": fixture("Bankverbindungen.csv"),
    "CSVs/Kontoumsaetze.csv": fixture("Kontoumsaetze.csv"),
    "CSVs/Zeiteintraege.csv": fixture("Zeiteintraege.csv"),
    "CSVs/Waren_oder_Dienstleistungen.csv": fixture("Waren_oder_Dienstleistungen.csv"),
    "CSVs/Angebote.csv": fixture("Angebote.csv"),
    "CSVs/Lieferscheine.csv": fixture("Lieferscheine.csv"),
    "CSVs/Mahnungen.csv": fixture("Mahnungen.csv"),
    "Rechnungen/Rechnung_1001_Muster_Consulting_2026_01_05.pdf": strToU8("%PDF-1.4 invoice"),
    "Rechnungen/Rechnung_Entwurf_Beispiel_Bau_2026_01_02.pdf": strToU8("%PDF-1.4 draft"),
    "Belege/301_1.pdf": strToU8("%PDF-1.4 expense-1"),
    "Belege/302_1.pdf": strToU8("%PDF-1.4 expense-2"),
    "Belege/302_2.pdf": strToU8("%PDF-1.4 expense-anhang"),
    "Angebote/Angebot_A-1001_Muster_Consulting_2026-03-06.pdf": strToU8("%PDF-1.4 offer"),
    "Angebote/Angebot_A-1002_Beispiel_Bau_2026_03_10.pdf": strToU8("%PDF-1.4 offer-2"),
    "Lieferscheine/Lieferschein_LS-1001_Muster_Consulting_2026-03-10.pdf": strToU8("%PDF-1.4 delivery"),
    "Mahnungen/Mahnung_R-1002-M1_Beispiel_Bau_2026-07-17.pdf": strToU8("%PDF-1.4 dunning"),
    "SEPA-Lastschriftmandate/mandat.pdf": strToU8("%PDF-1.4 sepa"),
    ...extra,
  });
}

describe("Papierkram-Export CSV", () => {
  it("liest Kontakte mit Land und Nummer", () => {
    const contacts = readKontakteCsv(fixture("Kontakte.csv"));
    expect(contacts[0]).toMatchObject({
      name: "Muster Consulting",
      art: "kunde",
      nummer: "10001",
      land: "DE",
      email: "info@muster-consulting.example",
    });
  });

  it("erkennt Entwürfe und Datumsformate in Rechnungen", () => {
    const rows = readRechnungenCsv(fixture("Rechnungen.csv"));
    expect(rows[0]).toMatchObject({ number: "Entwurf", draft: true, date: "2026-01-02", status: "Entwurf" });
    expect(rows[1]).toMatchObject({ number: "1001", draft: false, date: "2026-01-05", paidDate: "2026-01-07", gross: 4165 });
  });

  it("liest negative Belegbeträge und englische Status", () => {
    const rows = readBelegeCsv(fixture("Belege.csv"));
    expect(rows[0]).toMatchObject({ number: "301", status: "paid", gross: -789, provenance: "eu", date: "2026-01-01", paidDate: "2026-01-02" });
    expect(rows[1]).toMatchObject({ number: "302", privateShare: "80", gross: -4994 });
  });

  it("liest Bankverbindungen und Kontoumsätze mit Konto-Lookup", () => {
    const accounts = readBankverbindungenCsv(fixture("Bankverbindungen.csv"));
    expect(accounts).toHaveLength(2);
    expect(accounts[0]).toMatchObject({ id: "11", name: "Musterbank Geschäft", iban: "DE89370400440532013000" });
    const rows = readKontoumsaetzeCsv(fixture("Kontoumsaetze.csv"));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ accountId: "14", amount: -1407, date: "2023-09-08", instref: "PK-REF-1" });
    const mapped = mapPapierkramBankTransactions(rows, accounts);
    expect(mapped).toHaveLength(3);
    expect(mapped.find((t) => t.externalId === "PK-REF-1")).toMatchObject({
      accountId: "14",
      accountName: "Kartenzahlung Kasse",
      accountKind: "offline",
      amount: -1407,
    });
    expect(mapped.find((t) => t.accountId === "11" && t.amount === 12_000)?.accountIban).toBe("DE89370400440532013000");
  });

  it("ordnet ohne ID-Spalte Konten über Kontonummer und behält cleared (#3026)", () => {
    const accounts = readBankverbindungenCsv(
      strToU8(
        [
          "Name;Kontonummer;BLZ;IBAN;BIC;Hausbank;Benutzerkennung;Kundenkennung",
          "Nordlicht Bank;7;;DE89370400440532013000;COBADEFFXXX;ja;;",
          "Kartenkasse SumUp;9;;IE96SUMU99036510848057;SUMUIE22XXX;nein;;",
        ].join("\n"),
      ),
    );
    expect(accounts.map((a) => [a.id, a.name])).toEqual([
      ["7", "Nordlicht Bank"],
      ["9", "Kartenkasse SumUp"],
    ]);
    const header =
      "Status;Zahlungswert;Zahlungswährung;Storniert;Kunden-Referenz;Instref;GV-Code;Kategorie;Verwendungszweck;Primanota;SEPA?;Absender-IBAN;Absender-BIC;Absender-Kontonummer;Absender-BLZ;Absender-Währung;Absender-Name;Saldo-Wert;Saldo-Währung;Saldo-Zeitpunkt;Bankverbindung-ID;Valuta;Buchungsdatum;Importierungsdatum";
    const twin =
      'imported;10,00;EUR;nein;"";"";"";Transfer;Doppelt;"";ja;"";"";"";"";EUR;Muster GmbH;10.0;EUR;01.02.2026;7;"";01.02.2026;02.02.2026';
    const rows = readKontoumsaetzeCsv(
      strToU8(
        [
          header,
          'cleared;25,00;EUR;nein;"";PK-CLR-1;"";Transfer;Gutschrift;"";ja;"";"";"";"";EUR;Beispiel AG;25.0;EUR;03.02.2026;7;"";03.02.2026;04.02.2026',
          twin,
          twin,
          'imported;-3,50;EUR;nein;"";"";"";Card;Kaffee;"";nein;"";"";"";"";EUR;Café Beispiel;0;EUR;05.02.2026;9;"";05.02.2026;06.02.2026',
        ].join("\n"),
      ),
    );
    const mapped = mapPapierkramBankTransactions(rows, accounts);
    expect(mapped).toHaveLength(4);
    expect(mapped.filter((t) => t.status === "cleared")).toHaveLength(1);
    expect(mapped.filter((t) => t.amount === 1000)).toHaveLength(2);
    expect(mapped.find((t) => t.externalId === "PK-CLR-1")).toMatchObject({
      accountName: "Nordlicht Bank",
      accountIban: "DE89370400440532013000",
    });
    expect(mapped.find((t) => t.accountId === "9")).toMatchObject({
      accountName: "Kartenkasse SumUp",
      accountKind: "offline",
    });
  });

  it("liest Zahlungseingänge mit ISO-Datum und Belegbezug", () => {
    const rows = readZahlungseingaengeCsv(fixture("Zahlungseingaenge.csv"));
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ invoiceNumber: "1001", date: "2026-01-07", amount: 4165 }),
        expect.objectContaining({ invoiceNumber: "1002", date: "2026-04-29", amount: 296_310 }),
        expect.objectContaining({ expenseNumber: "304", date: "2026-02-11", amount: -20_728 }),
        expect.objectContaining({ expenseNumber: "304", date: "2026-03-12", amount: -20_728 }),
      ]),
    );
    expect(rows).toHaveLength(4);
  });

  it("liest Zeiteinträge und mappt Dauer sowie nicht abrechenbar", () => {
    expect(minutesOfHhMm("1:30")).toBe(90);
    expect(minutesOfHhMm("0:00")).toBe(0);
    const rows = readZeiteintraegeCsv(fixture("Zeiteintraege.csv"));
    expect(rows).toHaveLength(2);
    const mapped = mapPapierkramTimes(rows);
    expect(mapped[0]).toMatchObject({
      ok: true,
      time: {
        customerId: "Muster Consulting",
        workedOn: "2026-01-05",
        minutes: 90,
        nonBillable: false,
        billableMinutes: null,
        project: "Website Relaunch",
        hourlyRateCents: 9500,
      },
    });
    expect(mapped[1]).toMatchObject({
      ok: true,
      time: { minutes: 60, nonBillable: true, billableMinutes: null },
    });
    expect(mapped[0]?.ok && mapped[0].time.timeId).toHaveLength(64);
    const again = mapPapierkramTimes(rows);
    expect(again[0]?.ok && again[0].time.timeId).toBe(mapped[0]?.ok && mapped[0].time.timeId);
  });

  it("liest Waren und mappt Einheit sowie Steuersatz", () => {
    const rows = readWarenCsv(fixture("Waren_oder_Dienstleistungen.csv"));
    const mapped = mapPapierkramArticles(rows);
    expect(mapped[0]).toEqual({
      ok: true,
      article: {
        number: "AN-00001",
        description: "Beratung",
        detail: "Stundensatz Beratung",
        unit: "Std.",
        unitPrice: 9500,
        taxRate: 1900,
        priceIncludesTax: false,
        note: "",
      },
    });
    expect(mapped[1]).toMatchObject({
      ok: true,
      article: { number: "AN-00002", unit: "Stk.", unitPrice: 22_000, taxRate: 0 },
    });
  });

  it("liest Angebote, Lieferscheine und Mahnungen inkl. Punkt-Betrag und gemischter Daten", () => {
    const angebote = readAngeboteCsv(fixture("Angebote.csv"));
    expect(mapAngebot(angebote[0]!, [])).toMatchObject({
      kind: "AN",
      number: "A-1001",
      externalId: "papierkram-export/offer/A-1001",
      status: "Angenommen",
      net: 10_000,
      tax: 1900,
      gross: 11_900,
    });
    const lieferscheine = readLieferscheineCsv(fixture("Lieferscheine.csv"));
    expect(mapLieferschein(lieferscheine[0]!, [])).toMatchObject({
      kind: "LI",
      number: "LS-1001",
      date: "2026-03-10",
      net: null,
      gross: null,
    });
    expect(dunningAmountOf("258.4")).toBe(25_840);
    const mahnungen = readMahnungenCsv(fixture("Mahnungen.csv"));
    expect(mapMahnung(mahnungen[0]!, [])).toMatchObject({
      number: "R-1002-M1",
      externalId: "papierkram-export/dunning/R-1002-M1",
      level: 1,
      date: "2026-07-17",
      dueDate: "2026-08-16",
      sentDate: "2026-07-17",
      invoiceExternalId: "papierkram-export/invoice/1002",
      total: 25_840,
    });
  });
});

describe("Papierkram-Export PDF-Namen", () => {
  it("ordnet Beleg- und Rechnungs-PDFs zu", () => {
    expect(matchExpensePdf("301_1.pdf")).toEqual({ number: "301", index: 1 });
    expect(matchExpensePdf("302_2.pdf")).toEqual({ number: "302", index: 2 });
    expect(matchInvoicePdf("Rechnung_1001_Muster_Consulting_2026_01_05.pdf")).toEqual({ number: "1001" });
    expect(matchInvoicePdf("Rechnung_Entwurf_Beispiel_Bau_2026_01_02.pdf")).toBeNull();
  });

  it("nimmt Rechnungsnummern mit Bindestrich und Datum mit - oder _", () => {
    expect(matchInvoicePdf("Rechnung_R-01861_Max_Mustermann_2026-03-10.pdf")).toEqual({ number: "R-01861" });
    expect(matchInvoicePdf("Rechnung_R-01863-2_Muster_GmbH_Service_und_Entwicklung_2026-06-02.pdf")).toEqual({
      number: "R-01863-2",
    });
    expect(matchInvoicePdf("Rechnung_R-01863-S_Muster_GmbH_Service_und_Entwicklung_2026-06-02.pdf")).toEqual({
      number: "R-01863-S",
    });
    expect(matchInvoicePdf("Rechnung_R-01862_Beispiel_Werkzeug_GmbH_2026_03_16.pdf")).toEqual({ number: "R-01862" });
  });

  it("ordnet Angebots-, Lieferschein- und Mahnungs-PDFs zu", () => {
    expect(matchOfferPdf("Angebot_A-01861-2_Beispiel_Shop_2026-03-06.pdf")).toEqual({ number: "A-01861-2" });
    expect(matchDeliveryNotePdf("Lieferschein_LS-01861_Max_Mustermann_2026-03-10.pdf")).toEqual({ number: "LS-01861" });
    expect(matchDunningPdf("Mahnung_R-01865-M1_Beispiel_Werkzeug_Inc._2026-07-17.pdf")).toEqual({ number: "R-01865-M1" });
  });
});

describe("Papierkram-Export ZIP", () => {
  it("liest den Jahres-Export und überspringt Entwürfe sowie SEPA", () => {
    const preview = readPapierkramExport(sampleZip());
    const summary = papierkramExportSummary(preview);
    expect(summary).toMatchObject({
      contacts: 4,
      invoices: 3,
      expenses: 4,
      bankTransactions: 3,
      bankAccounts: 2,
      times: 2,
      articles: 2,
      offers: 2,
      deliveryNotes: 1,
      dunnings: 1,
      draftsSkipped: 1,
      withFile: 7,
      withoutFile: 4,
      invoiceGross: 304_640,
      expenseGross: 69_766,
      paymentsGross: 259_019,
    });
    expect(preview.warnings.some((w) => /Zeiteinträge: Im CSV/.test(w))).toBe(true);
    const invoice = preview.vouchers.find((v) => v.voucher.number === "1001")!;
    expect(invoice.voucher).toMatchObject({ number: "1001", direction: "einnahme", gross: 4165 });
    expect(invoice.payment).toMatchObject({ status: "balanced", openAmount: 0, items: [{ amount: 4165, date: "2026-01-07" }] });
    expect(invoice.files.map((f) => f.filename)).toEqual(["Rechnung_1001_Muster_Consulting_2026_01_05.pdf"]);
    const expense = preview.vouchers.find((v) => v.voucher.number === "302")!;
    expect(expense.voucher.gross).toBe(4994);
    expect(expense.voucher.direction).toBe("ausgabe");
    expect(expense.files).toHaveLength(2);
    expect(expense.raw).toMatchObject({ privatanteil: "80" });
    const partial = preview.vouchers.find((v) => v.voucher.number === "304")!;
    expect(partial.payment).toMatchObject({ status: "partlyPaid", items: [{ amount: -20_728 }, { amount: -20_728 }] });
    expect(preview.orders.find((o) => o.number === "A-1001")?.files).toHaveLength(1);
    expect(preview.dunnings[0]).toMatchObject({ number: "R-1002-M1", total: 25_840 });
    expect(preview.warnings.some((w) => /SEPA|mandat/i.test(w))).toBe(false);
    expect(preview.warnings.some((w) => /Angebot_/i.test(w))).toBe(false);
  });

  it("warnt bei fehlendem PDF und lehnt ZIP ohne CSVs ab", () => {
    const withoutPdf = readPapierkramExport(
      zipSync({
        "Kontakte.csv": fixture("Kontakte.csv"),
        "Rechnungen.csv": fixture("Rechnungen.csv"),
        "Belege.csv": fixture("Belege.csv"),
        "Zahlungseingaenge.csv": fixture("Zahlungseingaenge.csv"),
      }),
    );
    expect(withoutPdf.withoutFile).toBe(7);
    expect(withoutPdf.warnings.some((w) => /ohne zugeordnetes PDF/.test(w))).toBe(true);
    expect(() => readPapierkramExport(zipSync({ "andere.csv": strToU8("a;b") }))).toThrow(PapierkramExportError);
  });

  it("liest Pflicht-CSVs auch aus dem Ordner CSV/ (#3026)", () => {
    const preview = readPapierkramExport(
      zipSync({
        "CSV/Kontakte.csv": fixture("Kontakte.csv"),
        "CSV/Rechnungen.csv": fixture("Rechnungen.csv"),
        "CSV/Belege.csv": fixture("Belege.csv"),
        "CSV/Zahlungseingaenge.csv": fixture("Zahlungseingaenge.csv"),
      }),
    );
    expect(preview.contacts.length).toBeGreaterThan(0);
    expect(preview.vouchers.length).toBeGreaterThan(0);
  });

  it("lehnt getarnte Nicht-PDFs ab und bereinigt Backslash-Pfade im ZIP", () => {
    const preview = readPapierkramExport(
      zipSync({
        "CSVs/Kontakte.csv": fixture("Kontakte.csv"),
        "CSVs/Rechnungen.csv": fixture("Rechnungen.csv"),
        "CSVs/Belege.csv": fixture("Belege.csv"),
        "CSVs/Zahlungseingaenge.csv": fixture("Zahlungseingaenge.csv"),
        "Rechnungen/Rechnung_1001_Muster_Consulting_2026_01_05.pdf": strToU8("<html><script>alert(1)</script></html>"),
        "..\\..\\Belege\\301_1.pdf": strToU8("%PDF-1.4 ok"),
      }),
    );
    const inv = preview.vouchers.find((v) => v.voucher.number === "1001")!;
    expect(inv.files).toEqual([]);
    expect(preview.warnings.some((w) => /kein gültiges PDF/i.test(w))).toBe(true);
    const exp = preview.vouchers.find((v) => v.voucher.number === "301")!;
    expect(exp.files.map((f) => f.filename)).toEqual(["301_1.pdf"]);
  });

  it("unterscheidet bezahlt, teilbezahlt und unbezahlt bei Rechnungen ohne Zahlungszeilen", () => {
    const rechnungen = strToU8(
      [
        "Rechnungsnr.;Betreff;Kunde;Land;Projekt;Kundennummer;Datum;Fälligkeitsdatum;Status;Typ;Netto;USt.;Brutto;Skonto;Bezahlt;letztes Bezahldatum;Notiz;Mahnungsdatum;Waren & Dienstleistungen",
        "2001;;Muster Consulting;Deutschland;;10001;05.01.2026;19.01.2026;Teilbezahlt;Rechnung;100,00;19,00;119,00;0,00;50,00;;;;",
        "2002;;Muster Consulting;Deutschland;;10001;05.01.2026;19.01.2026;Unbezahlt;Rechnung;100,00;19,00;119,00;0,00;0,00;;;;",
        "2003;;Muster Consulting;Deutschland;;10001;05.01.2026;19.01.2026;Nicht bezahlt;Rechnung;100,00;19,00;119,00;0,00;0,00;;;;",
      ].join("\n"),
    );
    const preview = readPapierkramExport(
      zipSync({
        "CSVs/Kontakte.csv": fixture("Kontakte.csv"),
        "CSVs/Rechnungen.csv": rechnungen,
        "CSVs/Belege.csv": fixture("Belege.csv"),
        "CSVs/Zahlungseingaenge.csv": strToU8("Buchung;Kundennummer;Rechnungsnummer;Belegnummer;Datum;Betrag\n"),
      }),
    );
    const teil = preview.vouchers.find((v) => v.voucher.number === "2001")!;
    expect(teil.voucher.status).not.toBe("paid");
    expect(teil.payment).toMatchObject({ status: "partlyPaid", openAmount: 6900 });
    const unbezahlt = preview.vouchers.find((v) => v.voucher.number === "2002")!;
    expect(unbezahlt.voucher.status).not.toBe("paid");
    expect(unbezahlt.payment).toMatchObject({ status: "open", openAmount: 11_900 });
    const nichtBezahlt = preview.vouchers.find((v) => v.voucher.number === "2003")!;
    expect(nichtBezahlt.voucher.status).not.toBe("paid");
    expect(nichtBezahlt.payment).toMatchObject({ status: "open", openAmount: 11_900 });
  });

  it("übernimmt negative Kategoriebeträge bei Eingangs-Gutschriften", () => {
    const belege = strToU8(
      [
        "Belegnummer;Gegenstand;Lieferant;Datum;Zahlungsfrist;Zahlung am;Status;Netto;USt.;Brutto;Privatanteil;Herkunftsort;Kategorien;Projekte;Projektkunden;Projektkunden-Nr;Zusatz;Notizen",
        "399;Gutschrift;Elektromarkt;10.02.2026;24.02.2026;;unpaid;100,00;19,00;119,00;0;domestic;Software/EDV;;;;;",
      ].join("\n"),
    );
    const preview = readPapierkramExport(
      zipSync({
        "CSVs/Kontakte.csv": fixture("Kontakte.csv"),
        "CSVs/Rechnungen.csv": fixture("Rechnungen.csv"),
        "CSVs/Belege.csv": belege,
        "CSVs/Zahlungseingaenge.csv": strToU8("Buchung;Kundennummer;Rechnungsnummer;Belegnummer;Datum;Betrag\n"),
      }),
    );
    const gutschrift = preview.vouchers.find((v) => v.voucher.number === "399")!;
    expect(gutschrift.voucher.type).toBe("purchasecreditnote");
    expect(gutschrift.voucher.net).toBe(-10_000);
    expect(gutschrift.voucher.tax).toBe(-1900);
    expect(gutschrift.voucher.categories).toEqual([{ categoryId: "Software/EDV", net: -10_000, tax: -1900, rate: 1900 }]);
  });
});
