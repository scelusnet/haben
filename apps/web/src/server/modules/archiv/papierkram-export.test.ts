import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { leeren, setupTestDb, testDatabaseUrl } from "../../test-db.ts";

const fixtureDir = join(dirname(fileURLToPath(import.meta.url)), "../../../../../../packages/import/test-fixtures/papierkram-export");
const fixture = (name: string) => readFileSync(join(fixtureDir, name));

function sampleZip(): Uint8Array {
  return zipSync({
    "CSVs/Kontakte.csv": fixture("Kontakte.csv"),
    "CSVs/Rechnungen.csv": fixture("Rechnungen.csv"),
    "CSVs/Belege.csv": fixture("Belege.csv"),
    "CSVs/Zahlungseingaenge.csv": fixture("Zahlungseingaenge.csv"),
    "CSVs/Bankverbindungen.csv": fixture("Bankverbindungen.csv"),
    "CSVs/Kontoumsaetze.csv": fixture("Kontoumsaetze.csv"),
    "CSVs/Angebote.csv": fixture("Angebote.csv"),
    "CSVs/Lieferscheine.csv": fixture("Lieferscheine.csv"),
    "CSVs/Mahnungen.csv": fixture("Mahnungen.csv"),
    "Rechnungen/Rechnung_1001_Muster_Consulting_2026_01_05.pdf": strToU8("%PDF-1.4 invoice"),
    "Belege/301_1.pdf": strToU8("%PDF-1.4 expense-1"),
    "Belege/302_1.pdf": strToU8("%PDF-1.4 expense-2"),
    "Angebote/Angebot_A-1001_Muster_Consulting_2026-03-06.pdf": strToU8("%PDF-1.4 offer"),
    "Angebote/Angebot_A-1002_Beispiel_Bau_2026_03_10.pdf": strToU8("%PDF-1.4 offer-2"),
    "Lieferscheine/Lieferschein_LS-1001_Muster_Consulting_2026-03-10.pdf": strToU8("%PDF-1.4 delivery"),
    "Mahnungen/Mahnung_R-1002-M1_Beispiel_Bau_2026-07-17.pdf": strToU8("%PDF-1.4 dunning"),
  });
}

describe("Papierkram-Export: Archivjahr aus Dateiname (#3026)", () => {
  it("nimmt csv_and_pdf_20xx bzw. die letzte Jahreszahl, nicht das Export-Datum", async () => {
    const { guessYear } = await import("./papierkram-export.ts");
    expect(guessYear("export_demo_papierkram_2026-12-12_213240_csv_and_pdf_2025.zip")).toBe(2025);
    expect(guessYear("export_demo_papierkram_2026-12-12_213240_csv_and_pdf_2026.zip")).toBe(2026);
    expect(guessYear("papierkram-jahr-2024.zip")).toBe(2024);
    expect(guessYear("ohne-jahr.zip")).toBe(null);
  });
});

describe.skipIf(!testDatabaseUrl)("Papierkram-Export-Import (Postgres)", () => {
  let pk: typeof import("./papierkram-export.ts");
  let legacy: typeof import("./legacy-open.ts");
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    pk = await import("./papierkram-export.ts");
    legacy = await import("./legacy-open.ts");
  }, 90_000);

  afterAll(async () => {
    await sql?.end();
  });

  beforeEach(async () => {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`delete from archive_files`;
    });
    await leeren(
      sql,
    )`truncate legacy_dunning_files, legacy_dunnings, legacy_order_files, legacy_order_documents, legacy_bank_transactions, legacy_voucher_payments, lexoffice_voucher_files, lexoffice_vouchers, lexoffice_imports, contacts, company cascade`;
    await sql`insert into company (id, name, strasse, plz, ort, email, steuernummer, bundesland, kontenrahmen, versteuerung, rechtsform)
      values (1, 'Nordlicht', 'Hafenallee 3', '28217', 'Bremen', 'rechnung@example.com', '60/145/12345', 'HB', 'SKR03', 'ist', 'einzelunternehmen')`;
  });

  it("legt Kontakte, Belege, Aufträge, Mahnungen, PDFs und Zahlungen an und zieht PDFs beim zweiten Lauf nach", async () => {
    const withoutPdf = zipSync({
      "CSVs/Kontakte.csv": fixture("Kontakte.csv"),
      "CSVs/Rechnungen.csv": fixture("Rechnungen.csv"),
      "CSVs/Belege.csv": fixture("Belege.csv"),
      "CSVs/Zahlungseingaenge.csv": fixture("Zahlungseingaenge.csv"),
      "CSVs/Angebote.csv": fixture("Angebote.csv"),
      "CSVs/Lieferscheine.csv": fixture("Lieferscheine.csv"),
      "CSVs/Mahnungen.csv": fixture("Mahnungen.csv"),
    });
    const preview = pk.pkSummary(pk.previewPapierkramExport(sampleZip()));
    expect(preview).toMatchObject({
      invoices: 3,
      expenses: 4,
      offers: 2,
      deliveryNotes: 1,
      dunnings: 1,
      withFile: 7,
      invoiceGross: 304_640,
      expenseGross: 69_766,
      paymentsGross: 259_019,
    });

    const first = await pk.startPapierkramExportImport("test-user", withoutPdf, "papierkram-2026-ohne-pdf.zip");
    expect(first).toMatchObject({ imported: 7, skipped: 0, files: 0, offers: 2, deliveryNotes: 1, dunnings: 1 });
    expect(await sql`select count(*)::int as n from lexoffice_voucher_files`).toEqual([{ n: 0 }]);
    expect(await sql`select count(*)::int as n from legacy_order_documents where source = 'papierkram-export'`).toEqual([{ n: 3 }]);
    expect(await sql`select count(*)::int as n from legacy_dunnings where source = 'papierkram-export'`).toEqual([{ n: 1 }]);
    expect(await sql`select origin from legacy_order_files`).toEqual([]);
    expect(await sql`select total from legacy_dunnings`).toEqual([{ total: 25_840 }]);

    const sums = await sql`select
        coalesce(sum(gross) filter (where direction = 'einnahme'), 0)::int as invoice_gross,
        coalesce(sum(abs(gross)) filter (where direction = 'ausgabe'), 0)::int as expense_gross
      from lexoffice_vouchers where source = 'papierkram-export'`;
    expect(sums).toEqual([{ invoice_gross: preview.invoiceGross, expense_gross: preview.expenseGross }]);
    expect(await sql`select count(*)::int as n from legacy_voucher_payments`).toEqual([{ n: preview.paymentRows }]);

    const contacts = await sql`select name, kundennummer, telefon from contacts where name = 'Magentafarbener Mobilfunkanbieter'`;
    expect(contacts).toEqual([{ name: "Magentafarbener Mobilfunkanbieter", kundennummer: null, telefon: "+49301234567" }]);

    const second = await pk.startPapierkramExportImport("test-user", sampleZip(), "papierkram-2026.zip");
    expect(second).toMatchObject({ imported: 0, skipped: 7 });
    expect(second.files).toBeGreaterThanOrEqual(7);
    expect(await sql`select count(*)::int as n from lexoffice_voucher_files`).toEqual([{ n: 3 }]);
    expect(await sql`select count(*)::int as n from legacy_order_files`).toEqual([{ n: 3 }]);
    expect(await sql`select distinct origin from legacy_order_files`).toEqual([{ origin: "import" }]);
    expect(await sql`select count(*)::int as n from legacy_dunning_files`).toEqual([{ n: 1 }]);
    expect(await sql`select count(*)::int as n from legacy_voucher_payments`).toEqual([{ n: 4 }]);
    expect(await sql`select count(*)::int as n from legacy_bank_transactions where source = 'papierkram-export'`).toEqual([{ n: 3 }]);
    const bankAgain = await pk.startPapierkramExportImport("test-user", sampleZip(), "papierkram-2026-bank-nochmal.zip");
    expect(bankAgain.bankTransactions).toBe(3);
    expect(await sql`select count(*)::int as n from legacy_bank_transactions where source = 'papierkram-export'`).toEqual([{ n: 3 }]);
    expect(await sql`select count(*)::int as n from legacy_order_documents where source = 'papierkram-export'`).toEqual([{ n: 3 }]);
    expect(await sql`select count(*)::int as n from legacy_dunnings where source = 'papierkram-export'`).toEqual([{ n: 1 }]);
  }, 30_000);

  it("liefert übernommene Belege für offene Posten (nicht Archiv-only)", async () => {
    const bytes = sampleZip();
    await pk.startPapierkramExportImport("test-user", bytes, "papierkram-2026.zip");
    const fromPk = (await sql`select count(*)::int as n from lexoffice_vouchers where source = 'papierkram-export'`)[0]!;
    expect(fromPk.n).toBe(7);
    // Quelle nicht wie sevdesk-export aus openLegacyItems ausgeschlossen
    const items = await legacy.openLegacyItems();
    expect(items.some((item) => item.source === "sevdesk-export")).toBe(false);
    const partial = items.find((item) => item.source === "papierkram-export" && item.number === "304");
    expect(partial).toBeTruthy();
  }, 30_000);
});
