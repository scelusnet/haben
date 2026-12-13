import {
  applyPapierkramContactMerge,
  canMergePapierkramContact,
  PapierkramExportError,
  papierkramExportSummary,
  readPapierkramExport,
  rolesOfPapierkramContact,
  type PapierkramExportContact,
  type PapierkramExportPreview,
  type PapierkramExportVoucher,
  type PlannedPapierkramContact,
} from "@haben/import";
import { eq, sql } from "drizzle-orm";
import { withActor } from "../../db/actor.ts";
import { db, schema, type Tx } from "../../db/index.ts";
import type { LexofficeImportProgress, PapierkramExportProgress } from "../../db/schema.ts";
import { isUniqueViolation, UserError } from "../../errors.ts";
import { sha256Of } from "../../storage.ts";
import { telefonProblem } from "@haben/core";
import { insertContact, type ContactInput } from "../stammdaten/index.ts";
import { addArchiveFile, MAX_ARCHIVE_SIZE } from "./archive.ts";
import { attachVoucherFiles, storeLegacyVoucher, type LegacyKnownPayment, type LegacyOriginalFile } from "./legacy-store.ts";
import { importArticles, importBankTransactions, importDunnings, importOrders, importTimes } from "./papierkram-export-daten.ts";
import { finish, latestImportFor, refreshImportRuns, runningUploadsFor } from "./umzug-lauf.ts";
import { progressMessage } from "./umzug-gemeinsam.ts";

export const MAX_PAPIERKRAM_EXPORT_SIZE = 100 * 1024 * 1024;
const SOURCE = "papierkram-export" as const;
const running = runningUploadsFor(SOURCE);

export class PapierkramExportImportError extends UserError {}

export function previewPapierkramExport(bytes: Uint8Array): PapierkramExportPreview {
  try {
    return readPapierkramExport(bytes);
  } catch (error) {
    if (error instanceof PapierkramExportError) throw new PapierkramExportImportError(error.message);
    throw error;
  }
}

export function pkSummary(preview: PapierkramExportPreview) {
  return papierkramExportSummary(preview);
}

export const latestPapierkramExportImport = () => latestImportFor(SOURCE);

function analysisOf(filename: string, size: number, preview: PapierkramExportPreview): PapierkramExportProgress {
  return { filename, size, ...papierkramExportSummary(preview) };
}

/**
 * Importiert Kontakte, Zeiteinträge, Artikel, Rechnungen, Belege, Zahlungseingänge, Angebote, Lieferscheine,
 * Mahnungen und Kontoumsätze (Archiv) aus dem Jahres-ZIP.
 */
export async function startPapierkramExportImport(actor: string, bytes: Uint8Array, filename: string) {
  if (bytes.byteLength === 0) throw new PapierkramExportImportError("Die Datei ist leer.");
  if (bytes.byteLength > MAX_PAPIERKRAM_EXPORT_SIZE) throw new PapierkramExportImportError("Die Datei ist größer als 100 MB.");
  if ((await latestPapierkramExportImport())?.status === "laeuft") {
    throw new PapierkramExportImportError("Ein Papierkram-Export-Import läuft bereits.");
  }
  await refreshImportRuns();
  const preview = previewPapierkramExport(bytes);
  const analysis = analysisOf(filename.slice(0, 200), bytes.byteLength, preview);
  const progress: LexofficeImportProgress = {
    phase: "kontakte",
    contacts: 0,
    contactsLinked: 0,
    listed: preview.vouchers.length,
    imported: 0,
    skipped: 0,
    files: 0,
    failed: [],
    ignored: { drafts: preview.draftsSkipped },
    papierkramExport: analysis,
  };
  const [run] = await withActor(actor, (tx) =>
    tx.insert(schema.lexofficeImports).values({ source: SOURCE, progress }).returning({ id: schema.lexofficeImports.id }),
  ).catch((error: unknown) => {
    if (isUniqueViolation(error, "lexoffice_imports_one_running")) throw new PapierkramExportImportError("Ein Abruf läuft bereits.");
    throw error;
  });
  const importId = run!.id;
  running.add(importId);
  try {
    await archiveOriginal(actor, bytes, filename);
    const contactIds = await importContacts(actor, importId, preview.contacts, progress);
    await importTimes(actor, importId, preview.times, contactIds, progress);
    await importArticles(actor, importId, preview.articles, progress);
    progress.phase = "belege";
    await db.update(schema.lexofficeImports).set({ progress, updatedAt: new Date() }).where(eq(schema.lexofficeImports.id, importId));
    for (const item of preview.vouchers) {
      try {
        const result = await importVoucher(actor, importId, item, contactIds);
        if (result.created) progress.imported += 1;
        else progress.skipped += 1;
        progress.files += result.files;
      } catch (error) {
        progress.failed.push({
          lexofficeId: item.voucher.lexofficeId,
          number: item.voucher.number,
          message: progressMessage(error),
        });
      }
      if ((progress.imported + progress.skipped + progress.failed.length) % 20 === 0) {
        await db.update(schema.lexofficeImports).set({ progress, updatedAt: new Date() }).where(eq(schema.lexofficeImports.id, importId));
      }
    }
    await importOrders(actor, importId, preview.orders, contactIds, progress);
    await importDunnings(actor, importId, preview.dunnings, contactIds, progress);
    await importBankTransactions(actor, importId, preview.bankTransactions, progress);
    progress.phase = "fertig";
    await finish(importId, progress, "fertig", null);
    return { id: importId, ...pkSummary(preview), imported: progress.imported, skipped: progress.skipped, files: progress.files };
  } catch (error) {
    const message = progressMessage(error);
    await finish(importId, progress, "fehler", message);
    throw error instanceof PapierkramExportImportError ? error : new PapierkramExportImportError(message);
  } finally {
    running.delete(importId);
  }
}

async function archiveOriginal(actor: string, bytes: Uint8Array, filename: string) {
  const sha256 = sha256Of(bytes);
  const [existing] = await db.select({ id: schema.archiveFiles.id }).from(schema.archiveFiles).where(eq(schema.archiveFiles.sha256, sha256));
  if (existing) return existing.id;
  const year = guessYear(filename);
  const added = await addArchiveFile(
    actor,
    { bytes, filename: filename.slice(0, 200), kind: "sonstiges", year, note: "Papierkram-Jahres-Export" },
    MAX_ARCHIVE_SIZE,
  );
  return added.id;
}

function guessYear(filename: string): number | null {
  const match = /(20\d{2})/.exec(filename);
  return match ? Number(match[1]) : null;
}

async function importContacts(
  actor: string,
  importId: string,
  contacts: PapierkramExportContact[],
  progress: LexofficeImportProgress,
): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  const warned = new Set<string>();
  const warn = (key: string, message: string) => {
    if (warned.has(key) || !progress.papierkramExport) return;
    warned.add(key);
    progress.papierkramExport.warnings.push(message);
  };
  await withActor(actor, async (tx) => {
    for (const contact of contacts) {
      if (!contact.name) continue;
      try {
        const resolved = await resolveContact(tx, contact, warn);
        if (resolved.id) {
          progress.contactsLinked += 1;
          remember(ids, contact, resolved.id);
          continue;
        }
        const created = await insertContact(tx, contactInputOf(contact), { vergeben: false });
        progress.contacts += 1;
        remember(ids, contact, created.id);
      } catch (error) {
        // Ungültige Stammdaten einer Zeile sollen den Rest nicht stoppen; Verknüpfung läuft über den Namen.
        progress.failed.push({
          lexofficeId: `contact/${contact.nummer || contact.name}`,
          number: contact.nummer || contact.name,
          message: progressMessage(error),
        });
      }
    }
  });
  await db.update(schema.lexofficeImports).set({ progress, updatedAt: new Date() }).where(eq(schema.lexofficeImports.id, importId));
  return ids;
}

function remember(ids: Map<string, string>, contact: PapierkramExportContact, id: string) {
  if (contact.nummer) ids.set(contact.nummer, id);
  ids.set(`name:${contact.name.toLowerCase()}`, id);
}

function contactInputOf(contact: PapierkramExportContact): ContactInput {
  const roles = rolesOfPapierkramContact(contact);
  return {
    name: contact.name,
    kundennummer: roles.isCustomer ? contact.nummer : "",
    lieferantennummer: roles.isSupplier ? contact.nummer : "",
    adresszusatz: "",
    strasse: contact.strasse,
    plz: contact.plz,
    ort: contact.ort,
    land: contact.land || "DE",
    email: contact.email && looksEmail(contact.email) ? contact.email : "",
    telefon: contact.telefon && !telefonProblem(contact.telefon) ? contact.telefon : "",
    ustId: contact.ustId && /^[A-Z]{2}[0-9A-Z+*.]{2,12}$/.test(contact.ustId) ? contact.ustId : "",
    iban: contact.iban && /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(contact.iban) ? contact.iban : "",
    leitwegId: "",
    unsereLieferantennummer: "",
    defaultFormat: null,
    language: "de",
    isCustomer: roles.isCustomer,
    isSupplier: roles.isSupplier,
  };
}

function looksEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

type ContactRow = PlannedPapierkramContact & { id: string };

async function resolveContact(
  tx: Tx,
  contact: PapierkramExportContact,
  warn: (key: string, message: string) => void,
): Promise<{ id: string } | { id: null }> {
  const roles = rolesOfPapierkramContact(contact);
  const nameKey = contact.name.toLowerCase();

  if (contact.nummer) {
    const byNumber = await findContactByNumber(tx, contact.nummer, roles);
    if (byNumber) {
      await mergeContactIfNeeded(tx, byNumber, roles, contact.nummer);
      return { id: byNumber.id };
    }

    const sameName = await findContactsByName(tx, contact.name);
    const mergeable = sameName.find((row) => canMergePapierkramContact(row, roles, contact.nummer));
    if (mergeable) {
      await mergeContactIfNeeded(tx, mergeable, roles, contact.nummer);
      warn(
        `merge:${nameKey}`,
        `Kontakt „${contact.name}“ als Kunde und Lieferant — wird zu einem Kontakt mit beiden Rollen.`,
      );
      return { id: mergeable.id };
    }
    if (sameName.length > 0) {
      warn(
        `split:${nameKey}`,
        `Kontakt „${contact.name}“ mehrfach mit unterschiedlicher Nummer — werden getrennt angelegt.`,
      );
    }
    return { id: null };
  }

  const sameName = await findContactsByName(tx, contact.name);
  if (sameName.length === 1) {
    const row = sameName[0]!;
    await mergeContactIfNeeded(tx, row, roles, "");
    return { id: row.id };
  }
  return { id: null };
}

async function findContactByNumber(tx: Tx, nummer: string, roles: { isCustomer: boolean; isSupplier: boolean }): Promise<ContactRow | null> {
  if (roles.isCustomer) {
    const [row] = await tx
      .select({
        id: schema.contacts.id,
        name: schema.contacts.name,
        isCustomer: schema.contacts.isCustomer,
        isSupplier: schema.contacts.isSupplier,
        kundennummer: schema.contacts.kundennummer,
        lieferantennummer: schema.contacts.lieferantennummer,
      })
      .from(schema.contacts)
      .where(eq(schema.contacts.kundennummer, nummer))
      .limit(1);
    if (row) return row;
  }
  if (roles.isSupplier) {
    const [row] = await tx
      .select({
        id: schema.contacts.id,
        name: schema.contacts.name,
        isCustomer: schema.contacts.isCustomer,
        isSupplier: schema.contacts.isSupplier,
        kundennummer: schema.contacts.kundennummer,
        lieferantennummer: schema.contacts.lieferantennummer,
      })
      .from(schema.contacts)
      .where(eq(schema.contacts.lieferantennummer, nummer))
      .limit(1);
    if (row) return row;
  }
  return null;
}

async function findContactsByName(tx: Tx, name: string): Promise<ContactRow[]> {
  return tx
    .select({
      id: schema.contacts.id,
      name: schema.contacts.name,
      isCustomer: schema.contacts.isCustomer,
      isSupplier: schema.contacts.isSupplier,
      kundennummer: schema.contacts.kundennummer,
      lieferantennummer: schema.contacts.lieferantennummer,
    })
    .from(schema.contacts)
    .where(sql`lower(btrim(${schema.contacts.name})) = lower(btrim(${name}))`)
    .limit(5);
}

async function mergeContactIfNeeded(
  tx: Tx,
  existing: ContactRow,
  roles: { isCustomer: boolean; isSupplier: boolean },
  nummer: string,
): Promise<boolean> {
  const before = {
    isCustomer: existing.isCustomer,
    isSupplier: existing.isSupplier,
    kundennummer: existing.kundennummer,
    lieferantennummer: existing.lieferantennummer,
  };
  applyPapierkramContactMerge(existing, roles, nummer);
  if (
    before.isCustomer === existing.isCustomer &&
    before.isSupplier === existing.isSupplier &&
    before.kundennummer === existing.kundennummer &&
    before.lieferantennummer === existing.lieferantennummer
  ) {
    return false;
  }
  await tx
    .update(schema.contacts)
    .set({
      isCustomer: existing.isCustomer,
      isSupplier: existing.isSupplier,
      kundennummer: existing.kundennummer,
      lieferantennummer: existing.lieferantennummer,
    })
    .where(eq(schema.contacts.id, existing.id));
  return true;
}

async function findContact(tx: Tx, contact: PapierkramExportContact): Promise<string | null> {
  const resolved = await resolveContact(tx, contact, () => {});
  return resolved.id;
}

async function importVoucher(
  actor: string,
  importId: string,
  item: PapierkramExportVoucher,
  contactIds: Map<string, string>,
): Promise<{ created: boolean; files: number }> {
  return withActor(actor, async (tx) => {
    const contactId =
      (item.voucher.contactLexofficeId && contactIds.get(item.voucher.contactLexofficeId)) ||
      contactIds.get(`name:${item.voucher.contactName.toLowerCase()}`) ||
      (await findContact(tx, {
        name: item.voucher.contactName,
        art: item.kind === "invoice" ? "kunde" : "lieferant",
        nummer: item.voucher.contactLexofficeId ?? "",
        strasse: "",
        plz: "",
        ort: "",
        land: "DE",
        email: "",
        telefon: "",
        ustId: "",
        iban: "",
        notiz: "",
        raw: {},
      }));
    const files: LegacyOriginalFile[] = item.files.map((file) => ({
      role: file.role,
      sourceFileId: null,
      filename: file.filename,
      mimeType: "application/pdf",
      bytes: file.bytes,
    }));
    const payments: LegacyKnownPayment[] = item.payment.items.map((payment, index) => ({
      externalId: `${item.voucher.lexofficeId}/payment/${payment.date}/${payment.amount}/${index}`,
      date: payment.date,
      amount: payment.amount,
      accountName: payment.account ?? null,
      evidence: { source: SOURCE, type: payment.type },
    }));
    const stored = await storeLegacyVoucher(
      tx,
      {
        lexofficeId: item.voucher.lexofficeId,
        source: SOURCE,
        importId,
        type: item.voucher.type,
        direction: item.voucher.direction,
        number: item.voucher.number,
        date: item.voucher.date,
        dueDate: item.voucher.dueDate,
        serviceFrom: item.voucher.serviceFrom,
        serviceTo: item.voucher.serviceTo,
        status: item.voucher.status,
        contactId,
        contactName: item.voucher.contactName,
        currency: item.voucher.currency,
        net: item.voucher.net,
        tax: item.voucher.tax,
        gross: item.voucher.gross,
        taxes: item.voucher.taxes,
        categories: item.voucher.categories.map((category) => ({ ...category, name: "" })),
        payment: item.payment,
        remark: item.voucher.remark,
        raw: item.raw,
      },
      files,
      payments,
    );
    if (stored) return { created: true, files: stored.files };

    // Zweiter Lauf: Beleg schon da — fehlende PDFs und Zahlungszeilen nachziehen (wie sevDesk-Export)
    const [existing] = await tx
      .select({ id: schema.lexofficeVouchers.id })
      .from(schema.lexofficeVouchers)
      .where(eq(schema.lexofficeVouchers.lexofficeId, item.voucher.lexofficeId));
    if (!existing) return { created: false, files: 0 };
    const angehaengt = await attachVoucherFiles(tx, existing.id, files);
    for (const payment of payments) {
      await tx
        .insert(schema.legacyVoucherPayments)
        .values({
          voucherId: existing.id,
          importId,
          source: SOURCE,
          externalId: payment.externalId,
          date: payment.date,
          amount: payment.amount,
          accountName: payment.accountName,
          raw: payment.evidence,
        })
        .onConflictDoNothing({ target: [schema.legacyVoucherPayments.source, schema.legacyVoucherPayments.externalId] });
    }
    return { created: false, files: angehaengt };
  });
}
