import type { PapierkramExportContact } from "./types.ts";

/** Geplante Kontaktzeile nach Nummern-Vorrang und Rollen-Merge (#3024). */
export type PlannedPapierkramContact = {
  name: string;
  isCustomer: boolean;
  isSupplier: boolean;
  kundennummer: string | null;
  lieferantennummer: string | null;
};

export type PapierkramContactRoles = {
  isCustomer: boolean;
  isSupplier: boolean;
};

/** Kunde / Lieferant / beides aus der Papierkram-Kontaktart. */
export function rolesOfPapierkramContact(contact: Pick<PapierkramExportContact, "art">): PapierkramContactRoles {
  const isCustomer = contact.art === "kunde" || contact.art === "beide" || contact.art === "unbekannt";
  const isSupplier = contact.art === "lieferant" || contact.art === "beide";
  return {
    isCustomer: isCustomer || !isSupplier,
    isSupplier,
  };
}

/**
 * Plant, welche Kontakte aus den CSV-Zeilen entstehen: Treffer über Nummer,
 * Kunde+Lieferant gleicher Name → ein Kontakt mit beiden Rollen, gleicher Name
 * mit unterschiedlicher Nummer derselben Rolle → getrennte Kontakte (#3024).
 */
export function planPapierkramContacts(contacts: PapierkramExportContact[]): {
  planned: PlannedPapierkramContact[];
  warnings: string[];
} {
  const planned: PlannedPapierkramContact[] = [];
  const warnings: string[] = [];
  const warned = new Set<string>();

  const warnOnce = (key: string, message: string) => {
    if (warned.has(key)) return;
    warned.add(key);
    warnings.push(message);
  };

  for (const contact of contacts) {
    if (!contact.name) continue;
    const roles = rolesOfPapierkramContact(contact);
    const nameKey = contact.name.toLowerCase();

    if (contact.nummer) {
      const byNumber = planned.find(
        (row) =>
          (roles.isCustomer && row.kundennummer === contact.nummer) ||
          (roles.isSupplier && row.lieferantennummer === contact.nummer),
      );
      if (byNumber) {
        applyPapierkramContactMerge(byNumber, roles, contact.nummer);
        continue;
      }

      const sameName = planned.filter((row) => row.name.toLowerCase() === nameKey);
      const mergeable = sameName.find((row) => canMergePapierkramContact(row, roles, contact.nummer));
      if (mergeable) {
        applyPapierkramContactMerge(mergeable, roles, contact.nummer);
        warnOnce(
          `merge:${nameKey}`,
          `Kontakt „${contact.name}“ als Kunde und Lieferant — wird zu einem Kontakt mit beiden Rollen.`,
        );
        continue;
      }
      if (sameName.length > 0) {
        warnOnce(
          `split:${nameKey}`,
          `Kontakt „${contact.name}“ mehrfach mit unterschiedlicher Nummer — werden getrennt angelegt.`,
        );
      }
      planned.push(plannedFrom(contact, roles));
      continue;
    }

    const sameName = planned.filter((row) => row.name.toLowerCase() === nameKey);
    if (sameName.length === 1) {
      applyPapierkramContactMerge(sameName[0]!, roles, "");
      continue;
    }
    planned.push(plannedFrom(contact, roles));
  }

  return { planned, warnings };
}

/** Ob eine bestehende Zeile die Nummer/Rolle der CSV-Zeile aufnehmen kann. */
export function canMergePapierkramContact(
  existing: PlannedPapierkramContact,
  roles: PapierkramContactRoles,
  nummer: string,
): boolean {
  if (roles.isCustomer && existing.kundennummer && existing.kundennummer !== nummer) return false;
  if (roles.isSupplier && existing.lieferantennummer && existing.lieferantennummer !== nummer) return false;
  const addsCustomer = roles.isCustomer && (!existing.isCustomer || !existing.kundennummer);
  const addsSupplier = roles.isSupplier && (!existing.isSupplier || !existing.lieferantennummer);
  return addsCustomer || addsSupplier;
}

/** Ergänzt Rollen und fehlende Nummern an einem geplanten oder bestehenden Kontakt. */
export function applyPapierkramContactMerge(
  existing: PlannedPapierkramContact,
  roles: PapierkramContactRoles,
  nummer: string,
): void {
  if (roles.isCustomer) {
    existing.isCustomer = true;
    if (nummer && !existing.kundennummer) existing.kundennummer = nummer;
  }
  if (roles.isSupplier) {
    existing.isSupplier = true;
    if (nummer && !existing.lieferantennummer) existing.lieferantennummer = nummer;
  }
}

function plannedFrom(contact: PapierkramExportContact, roles: PapierkramContactRoles): PlannedPapierkramContact {
  return {
    name: contact.name,
    isCustomer: roles.isCustomer,
    isSupplier: roles.isSupplier,
    kundennummer: roles.isCustomer && contact.nummer ? contact.nummer : null,
    lieferantennummer: roles.isSupplier && contact.nummer ? contact.nummer : null,
  };
}
