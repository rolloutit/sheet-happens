/** Made-up parties for the tests. Every value is unique, so a test can look for any one of them. */
import { inflateRawSync } from "node:zlib";

import type { ContractDetails, ContractValues } from "@/src/lib/contracts";
import { DEFAULT_PROJECT_TERMS } from "./order-content";

export const orderDetails: ContractDetails = {
  "company.legalName": "Példa Fővállalkozó Kft.",
  "company.seat": "1000 Mintaváros, Fő út 1.",
  "company.registrationNumber": "00-00-000001",
  "company.taxNumber": "00000001-0-00",
  "company.representativeName": "Őszi Űrhajós",
  "company.representativeTitleHu": "ügyvezető",
  "company.representativeTitleEn": "managing director",
  "company.contactName": "Kapcsolat Tartó",
  "company.contactEmail": "office@example.com",
  "company.signingPlace": "Mintaváros",
  "contractor.businessName": "Fűtő Győző e.v.",
  "contractor.seat": "2000 Próbafalva, Kőris utca 2.",
  "contractor.registrationNumber": "",
  "contractor.taxNumber": "00000002-0-00",
  "contractor.contactName": "Fűtő Győző",
  "contractor.contactEmail": "gyozo@example.com",
  "contractor.frameworkContractDate": "2025-03-04",
  "contractor.vatAdded": "yes",
  "contractor.preferredLanguage": "hu",
  "project.nameHu": "Atlasz felület",
  "project.nameEn": "Atlas interface",
  "project.clientName": "Example Client Ltd.",
  "project.taskHu": "Webes felület fejlesztése",
  "project.taskEn": "Development of a web interface",
  "project.servicesHu": "Tervezés\nFejlesztés és tesztelés",
  "project.servicesEn": "Design\nDevelopment and testing",
  ...DEFAULT_PROJECT_TERMS,
};

export const orderValues: ContractValues = {
  fee: { amount: "17250.5", currencyCode: "HUF" },
  previousFee: { amount: "35", currencyCode: "EUR" },
  effectiveFrom: "2027-02-01",
  issuedOn: "2027-01-15",
};

/** An employee, with made-up identifiers whose check digits are right. */
export const amendmentDetails: ContractDetails = {
  "company.legalName": "Példa Fővállalkozó Kft.",
  "company.seat": "1000 Mintaváros, Fő út 1.",
  "company.registrationNumber": "00-00-000001",
  "company.taxNumber": "00000001-0-00",
  "company.representativeName": "Őszi Űrhajós",
  "company.representativeTitleHu": "ügyvezető",
  "company.signingPlace": "Mintaváros",
  "employee.legalName": "Kőműves Hajnalka Tünde",
  "employee.birthPlace": "Próbafalva",
  "employee.birthDate": "1991-02-03",
  "employee.motherName": "Árvíztűrő Mirtusz",
  "employee.socialSecurityNumber": "123456788",
  "employee.taxIdentifier": "8123456786",
  "employee.contractDate": "2024-05-06",
};

export const amendmentValues: ContractValues = {
  fee: { amount: "345000", currencyCode: "HUF" },
  previousFee: { amount: "310000", currencyCode: "HUF" },
  effectiveFrom: "2027-02-01",
  issuedOn: "2027-01-15",
};

/** One file out of a zip, which is what a .docx is. */
export function readZipEntry(zip: Buffer, name: string): string {
  // The central directory: a zip written as a stream has no sizes in front of the files.
  let at = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  while (at >= 0 && zip.readUInt32LE(at) === 0x02014b50) {
    const nameLength = zip.readUInt16LE(at + 28);
    if (zip.toString("utf8", at + 46, at + 46 + nameLength) === name) {
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      return (zip.readUInt16LE(at + 10) === 0 ? data : inflateRawSync(data)).toString("utf8");
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`${name} is not in the zip`);
}

/** The words of a Word document, a line per paragraph. */
export function wordText(docx: Buffer): string {
  return readZipEntry(docx, "word/document.xml")
    .split("</w:p>")
    .map((paragraph) =>
      Array.from(paragraph.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g), ([, text]) => text).join(
        "",
      ),
    )
    .join("\n")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
