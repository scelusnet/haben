---
title: Umzug aus Papierkram über den Jahres-Export
description: >-
  Jahres-ZIP aus Papierkram: Kontakte, Rechnungen, Belege, Zahlungen, Angebote, Lieferscheine,
  Mahnungen, Zeiteinträge, Artikel, Kontoumsätze (Archiv) und PDFs; Testlauf, Mehrjahres-Import und Grenzen.
---

# Umzug aus Papierkram

Diese Seite beschreibt nur den **Jahres-ZIP** (CSV + PDFs) — ohne API-Schlüssel. Der Umzug über die Papierkram-API ist eine **eigene Funktion** (eigenes Issue), nicht Teil dieses Exports. Den allgemeinen Ablauf (Stichtag, offene Posten, Exporte, Abgleich) beschreibt [Umzug nach Haben](umzug.md). Hier: Format, Erkennung und Abbildung.

Unter **Archiv › Umzug** → **Bisherige Buchhaltung** → **Papierkram-Export**.

Export in Papierkram: **Einstellungen › Export** (eine ZIP je Geschäftsjahr). [Datenexport aus Papierkram](https://www.papierkram.de/hilfe/datenexport/)

## ZIP-Aufbau

Typische Ordner (Namen können leicht abweichen; Haben sucht die Dateien rekursiv). Der CSV-Ordner heißt je nach Export `CSVs/` oder `CSV/`:

| Pfad / Datei | Inhalt |
| --- | --- |
| `CSVs/Kontakte.csv` bzw. `CSV/Kontakte.csv` | Stammdaten Kunden/Lieferanten |
| `CSVs/Rechnungen.csv` | Ausgangsrechnungen |
| `CSVs/Belege.csv` | Eingangsbelege |
| `CSVs/Zahlungseingänge.csv` | Zahlungszeilen (auch ohne Umlaut im Dateinamen) |
| `CSVs/Kontoumsätze.csv` | Bankumsätze (optional; auch ohne Umlaut im Dateinamen) |
| `CSVs/Bankverbindungen.csv` | Konten zu den Umsätzen (optional; ID sonst Kontonummer/Zeile) |
| `CSVs/Zeiteinträge.csv` | Zeiteinträge → [Leistungen](leistungen.md) (optional; auch ohne Umlaut) |
| `CSVs/Waren_oder_Dienstleistungen.csv` | Artikelstammdaten (optional) |
| `CSVs/Angebote.csv` | Angebote → Archiv-Auftragsdokumente (optional) |
| `CSVs/Lieferscheine.csv` | Lieferscheine → Archiv (optional; ohne Beträge) |
| `CSVs/Mahnungen.csv` | Mahnungen → Archiv (optional; keine Forderung) |
| `CSVs/Projekte.csv` | wird **nicht** importiert (Projekt nur als Text an Zeiteinträgen) |
| `Rechnungen/*.pdf` | Rechnungs-PDFs |
| `Belege/*.pdf` | Beleg-PDFs |
| `Angebote/*.pdf` | Angebots-PDFs |
| `Lieferscheine/*.pdf` | Lieferschein-PDFs |
| `Mahnungen/*.pdf` | Mahnungs-PDFs |
| `SEPA-Lastschriftmandate/` | wird **ignoriert** |

**Erkennung:** ZIP gilt als Papierkram-Export, wenn alle vier Pflicht-CSVs (Kontakte, Rechnungen, Belege, Zahlungseingänge) irgendwo im Archiv liegen. Fehlt eine, bricht der Testlauf ab. Grenze: 100 MB je Upload.

**Mehrere Jahre:** Eine ZIP je Geschäftsjahr nacheinander. Kontakte (Nummer/Name), Belege, Aufträge, Mahnungen, Kontoumsätze, Zeiteinträge (Fingerprint) und Artikel (Nummer bzw. Bezeichnung) werden nicht verdoppelt.

## CSV-Formate

Trennzeichen `;`, Beträge deutsch (`1.234,56`), UTF-8.

| Datei | Datumsspalten | Beträge / Dauer | Status |
| --- | --- | --- | --- |
| `Rechnungen.csv`, `Belege.csv` | Beleg-/Rechnungsdatum, Fristen: `TT.MM.JJJJ` | Belege oft **negativ** (Ausgabe) | Rechnungen deutsch (`Bezahlt`, `Entwurf`, …); Belege englisch (`paid`, `partially_paid`, …) |
| `Zahlungseingänge.csv` | `JJJJ-MM-TT` | Vorzeichen aus Papierkram (Ausgaben negativ) | — |
| `Kontoumsätze.csv` | Buchungsdatum / Valuta: `TT.MM.JJJJ` | `Zahlungswert` deutsch mit Vorzeichen | `imported` / `discarded` (beides archiviert) |
| `Zeiteinträge.csv` | `TT.MM.JJJJ` | Dauer `hh:mm` (nicht die Spalte `Betrag`) | `Nicht-Abrechenbar` ja/nein; kein Feld „abgerechnet“ |
| `Waren_oder_Dienstleistungen.csv` | — | `Netto-Preis`; `USt.-Satz` 0/7/19 | — |
| `Angebote.csv` | `TT.MM.JJJJ` | Netto/USt./Brutto deutsch | Status-Text (`Angenommen`, `Abgelehnt`, …) |
| `Lieferscheine.csv` | Datum deutsch; Sendungsdatum oft ISO mit Uhrzeit | keine Beträge | — |
| `Mahnungen.csv` | Mahnung deutsch; Rechnungs-/Frist-Daten oft ISO; Sendungsdatum mit Offset | `Rechnungsbetrag` oft Punkt-Dezimal (`258.4`) | `Level` als Stufe |

### Abbildung der Belege

| Papierkram | Haben |
| --- | --- |
| Rechnung (nicht Entwurf) | Archivbeleg, Richtung Einnahme, ID `papierkram-export/invoice/<Rechnungsnr.>` |
| Beleg | Archivbeleg, Richtung Ausgabe, Beträge positiv (Vorzeichen aus der CSV nur für Gutschrift-Erkennung), ID `papierkram-export/expense/<Belegnummer>` |
| `Typ` Abschlag/Anzahlung | `downpaymentinvoice` |
| Status bezahlt / `paid` | Zahlungsstand `balanced` |
| `partially_paid` bzw. mehrere Zahlungszeilen | `partlyPaid`, offener Rest = \|Brutto\| − Summe \|Zahlungen\| |
| Privatanteil, Herkunftsort, Kategorie | Rohdaten / Bemerkung; **keine** Privatanteil-Buchung |

### Zahlungseingänge

Jede Zeile hängt an `Rechnungsnummer` oder `Belegnummer`. Mehrere Zeilen = Teilzahlungen. Fehlt die Zeile, gilt nur der Status bzw. `Zahlung am` / `letztes Bezahldatum` als Stand — **ohne** erfundene Einzelzahlung.

### Kontakte

Aus `Kontakte.csv`: Name, Rolle (Kunde/Lieferant), Nummer, Anschrift, E-Mail, Telefon (wenn syntaktisch gültig), USt-IdNr., IBAN. Landestext → ISO-2 (`Deutschland` → `DE`). Vorhandene Kontakte: Treffer über Kunden-/Lieferantennummer, sonst eindeutiger Name. Lieferanten nur auf Belegen, die nicht in `Kontakte.csv` stehen, bleiben ohne `contactId` (Name am Beleg).

### Kontoumsätze

Aus `Kontoumsätze.csv` und optional `Bankverbindungen.csv`: alle Zeilen mit Status `imported`, `discarded` oder `cleared` landen in `legacy_bank_transactions` unter der Quelle `papierkram-export` — **nur Archiv**, nicht gebucht und nicht im Bankabgleich (wie die Bankumsätze aus sevDesk). `Bankverbindung-ID` ist die Kontokennung; Name und IBAN kommen aus `Bankverbindungen.csv` über die ID-Spalte, sonst über die Kontonummer oder die 1-basierte Zeilennummer der Bankverbindung. Ohne eigene Umsatz-ID (`Instref`) bildet Haben eine Kennung aus Konto, Datum, Betrag und weiteren Feldern **einschließlich Zeilenindex**, damit identische CSV-Zeilen nicht zusammenfallen. Im Jahresexport erscheinen sie unter `lexoffice/bankumsaetze.csv`, ohne Tage, die Haben für dasselbe Konto selbst führt.

Das Geschäftsjahr der abgelegten Original-ZIP kommt aus dem Dateinamen: zuerst `csv_and_pdf_20xx`, sonst die **letzte** Jahreszahl (nicht das Export-Datum am Anfang des Namens).

### Zeiteinträge {#zeiteintraege}

Aus `Zeiteinträge.csv`: Dauer `hh:mm` → Minuten, `Nicht-Abrechenbar` → nicht abrechenbar, Projekt als Freitext. Kunde über den Namen aus `Kontakte.csv` (nach dem Kontaktimport). Stabile Kennung aus Datum, Zeiten, Kunde, Projekt, Dauer und Kommentar — ein zweiter Import aktualisiert offene Einträge statt sie zu verdoppeln. Die CSV kennzeichnet **nicht**, ob eine Zeit in Papierkram schon abgerechnet war; solche Zeilen können unter Leistungen als offen erscheinen und müssen ggf. von Hand bereinigt werden.

### Artikel {#artikel}

Aus `Waren_oder_Dienstleistungen.csv`: Bezeichnung, Artikelnummer, Beschreibung, Netto-Preis, Einheit (`Stunde` → `Std.`, `1`/leer → `Stk.`), Steuersatz 0/7/19 %. Vorhandene Artikel mit gleicher Nummer (sonst gleicher Bezeichnung) bleiben unverändert.

### Angebote und Lieferscheine {#auftraege}

Aus `Angebote.csv` / `Lieferscheine.csv` ins Archiv (`legacy_order_documents`), ohne Buchungswirkung: Angebote als `AN` mit Netto/USt/Brutto, Lieferscheine als `LI` ohne Beträge. Kennung `papierkram-export/offer/<Nr.>` bzw. `…/delivery/<Nr.>`. Auftragsbestätigungen fehlen im Jahres-ZIP und werden nicht erzeugt. Positionen zu Rechnungen/Belegen liefert der ZIP nicht (nur Summen bzw. Artikelnummern).

### Mahnungen {#mahnungen}

Aus `Mahnungen.csv` ins Archiv (`legacy_dunnings`), keine Forderung und kein Umsatz: Stufe aus `Level`, Verweis auf die gemahnte Rechnung über `papierkram-export/invoice/<Rechnungsnummer>`, Betrag aus `Rechnungsbetrag` (auch englische Schreibweise). Spalte `Rechnungsfirst` ist die Frist der Rechnung (Papierkram-Tippfehler), die Mahnungsfrist steht in `Fälligkeitsdatum`.

## PDF-Zuordnung

| Art | Dateiname | Regel |
| --- | --- | --- |
| Beleg | `{Belegnummer}_1.pdf` | Nummer vor `_n`; `_2`, `_3`, … = weitere Anhänge |
| Rechnung | `Rechnung_<nr>_<Kunde>_<YYYY-MM-DD>.pdf` | Nummer bis zum ersten `_` nach `Rechnung_`; Datum auch mit `_` (`YYYY_MM_DD`) |
| Entwurf | `Rechnung_Entwurf_…` | wird **nicht** übernommen |
| Angebot | `Angebot_<nr>_<Kunde>_<YYYY-MM-DD>.pdf` | wie Rechnung, Präfix `Angebot_` |
| Lieferschein | `Lieferschein_<nr>_…` | Präfix `Lieferschein_` |
| Mahnung | `Mahnung_<nr>_…` | Präfix `Mahnung_` |

Fehlende PDFs: Warnung im Testlauf, Beleg bzw. Dokument landet trotzdem. Zweiter Upload derselben IDs hängt fehlende Dateien und Zahlungszeilen nach; schon vorhandene Belege und Aufträge werden nicht erneut angelegt.

## Testlauf und Import

1. ZIP wählen → **Testlauf starten** (nur lesen).
2. Gegenprobe in der Vorschau: Anzahlen (Kontakte, Rechnungen, Belege, Zahlungszeilen, Angebote, Lieferscheine, Mahnungen, Zeiteinträge, Artikel, Kontoumsätze/Bankkonten, mit/ohne PDF), Summen Brutto Rechnungen / Belege, Summe aller Zahlungszeilen (Vorzeichen wie in der CSV — **nicht** gleich Brutto Rechnungen + Belege).
3. **Diese Daten importieren** → Belege, Aufträge, Mahnungen und Kontoumsätze unveränderlich archiviert, Zeiteinträge und Artikel in den Stammdaten/Leistungen; Original-ZIP unter Archivdateien.
4. Weitere Jahres-ZIPs ebenso — Duplikate werden übersprungen.

Entwürfe (`Rechnungsnr.` oder Status `Entwurf`) zählen als ausgelassen, landen nicht im Archiv.

## Nach dem Import

Im [Abgleich je Jahr](umzug.md#schritt-5-abgleich-je-jahr) können fehlende Beleg-PDFs und fehlende DATEV-/ELSTER-/Kontoauszüge als unvollständig stehen; die Jahres-ZIP liegt schon unter Archivdateien. Offene Posten und Nummernkreis: wie [Umzug nach Haben](umzug.md#schritt-3-offene-posten-übernehmen) bzw. [Rechnungsnummern weiterzählen](umzug.md#rechnungsnummern-weiterzählen).

| Meldung bei offenen Posten | Bedeutung |
| --- | --- |
| Übernehmen | Offen und mit PDF |
| keine Datei aus Papierkram-Export | Offen, PDF fehlt schon im ZIP |
| teilweise bezahlt – Rest … | Skonto oder Rest trotz Status „bezahlt“ — Rest erst in Papierkram ausgleichen oder in Haben buchen |

Nur Posten ohne Blocker übernehmen. Zeiteinträge unter Leistungen prüfen (CSV ohne „abgerechnet“).

## Was fehlt / woanders her

| Fehlt im ZIP-Umzug | Alternative |
| --- | --- |
| SEPA-Mandate | manuell / später |
| Live-Bankabgleich (Abruf, CAMT/CSV) | [Bank](bank.md); Kontoumsätze aus dem ZIP sind nur Archiv |
| Auftragsbestätigungen | nicht im Jahres-ZIP; ggf. später über API |
| Positionszeilen zu Rechnungen/Belegen | nur Summen im CSV; Original-PDF |
| DATEV-/GoBD-Stapel, ELSTER, Kontoauszüge | [Exporte ablegen](umzug.md#schritt-4-exporte-ablegen) |
| Abruf über die Papierkram-API | eigene Funktion, nicht dieser ZIP-Umzug |

Die Quelle ist **kein** reines Archiv wie der sevDesk-Export: offene Beträge aus Zahlungsstand gehen in Schritt 3.

Vor der Kündigung: [Checkliste](umzug.md#vor-der-kündigung).
