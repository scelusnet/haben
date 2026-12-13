import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestDb, testDatabaseUrl } from "../../test-db.ts";
import { papierkramStornoBaseNumber, papierkramStornoCreditnoteIds } from "./umzug-abgleich.ts";

/*
 * #3022: Papierkram liefert zur stornierten Rechnung das Original (`voided`) und die Stornorechnung
 * (`creditnote`, negativ). voided fällt schon aus den Abgleich-Summen; die Stornorechnung darf die
 * Einnahmen nicht noch einmal mindern. Die Belegliste zeigt beide weiter.
 */
describe("Papierkram-Stornopaar: Nummern", () => {
  it("erkennt Basisnummer aus …-S und …-1", () => {
    expect(papierkramStornoBaseNumber("R-0002-S")).toBe("R-0002");
    expect(papierkramStornoBaseNumber("R-01862-S")).toBe("R-01862");
    expect(papierkramStornoBaseNumber("R-0002-1")).toBe("R-0002");
    expect(papierkramStornoBaseNumber("R-0002")).toBe(null);
  });

  it("ordnet nur creditnotes dem voided-Original zu", () => {
    const ids = papierkramStornoCreditnoteIds([
      { source: "papierkram-export", type: "invoice", status: "paid", number: "R-0001", lexofficeId: "pk/1" },
      { source: "papierkram-export", type: "invoice", status: "voided", number: "R-0002", lexofficeId: "pk/2" },
      { source: "papierkram-export", type: "creditnote", status: "paid", number: "R-0002-S", lexofficeId: "pk/2s" },
      { source: "papierkram-export", type: "creditnote", status: "paid", number: "GS-9", lexofficeId: "pk/gs" },
      { source: "lexoffice", type: "creditnote", status: "paid", number: "R-0002-S", lexofficeId: "lx/2s" },
    ]);
    expect([...ids]).toEqual(["pk/2s"]);
  });
});

describe.skipIf(!testDatabaseUrl)("Umzug: Papierkram-Stornorechnung im Jahresabgleich (#3022)", () => {
  let lexoffice: typeof import("./umzug-abgleich.ts") & typeof import("./umzug-umsatzsteuer.ts");
  let sql: postgres.Sql;

  beforeAll(async () => {
    sql = await setupTestDb();
    lexoffice = { ...(await import("./umzug-abgleich.ts")), ...(await import("./umzug-umsatzsteuer.ts")) };

    const [importRow] = await sql<{ id: string }[]>`
      insert into lexoffice_imports (source, status, progress, finished_at)
      values ('papierkram-export', 'fertig', '{}'::jsonb, now())
      returning id`;
    const taxesPaid = JSON.stringify([{ rate: 0, net: 100_000, tax: 0 }]);
    const taxesVoided = JSON.stringify([{ rate: 0, net: 50_000, tax: 0 }]);
    const taxesStorno = JSON.stringify([{ rate: 0, net: -50_000, tax: 0 }]);
    const raw = JSON.stringify({ source: "papierkram-export", kind: "invoice" });
    await sql`
      insert into lexoffice_vouchers
        (lexoffice_id, import_id, source, type, direction, number, date, status, net, tax, gross, taxes, categories, raw)
      values
        ('papierkram-export/invoice/R-0001', ${importRow!.id}, 'papierkram-export', 'invoice', 'einnahme', 'R-0001', '2026-03-01', 'paid', 100000, 0, 100000, ${taxesPaid}::jsonb, '[]'::jsonb, ${raw}::jsonb),
        ('papierkram-export/invoice/R-0002', ${importRow!.id}, 'papierkram-export', 'invoice', 'einnahme', 'R-0002', '2026-03-10', 'voided', 50000, 0, 50000, ${taxesVoided}::jsonb, '[]'::jsonb, ${raw}::jsonb),
        ('papierkram-export/invoice/R-0002-S', ${importRow!.id}, 'papierkram-export', 'creditnote', 'einnahme', 'R-0002-S', '2026-03-11', 'paid', -50000, 0, -50000, ${taxesStorno}::jsonb, '[]'::jsonb, ${raw}::jsonb)`;
  }, 30_000);

  afterAll(async () => {
    await sql?.end();
  });

  it("zählt nur die bezahlte Rechnung in den Einnahmen; Belegliste zeigt Original und Storno", async () => {
    const year = (await lexoffice.reconciliation()).years.find((y) => y.year === 2026)!;
    expect(year.einnahmen).toMatchObject({ count: 1, net: 100_000, tax: 0 });

    const { vouchers } = await lexoffice.legacyVouchersForPeriod({
      period: "2026",
      direction: "alle",
      search: "",
      withPayments: true,
      limit: 50,
    });
    expect(vouchers.map((v) => [v.number, v.status, v.type]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ["R-0001", "paid", "invoice"],
      ["R-0002", "voided", "invoice"],
      ["R-0002-S", "paid", "creditnote"],
    ]);
  });
});
