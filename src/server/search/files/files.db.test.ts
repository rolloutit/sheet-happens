// @vitest-environment node
/**
 * Search in uploaded files, from the PDF to the result, on a real Postgres. Most of it is about what
 * must **not** happen: a member finding a word of a file that is not theirs.
 *
 * Runs with `pnpm test:db` against the e2e database, and is skipped by plain `pnpm test`.
 */
import { afterAll, describe, expect, it, vi } from "vitest";

import { prisma } from "@/src/server/db/client";
import type { ObjectStorage } from "@/src/server/storage/object-storage";

import { searchData } from "../search";
import type { SearchDb, SearchViewer } from "../types";
import {
  addDocument,
  addFilesForEveryone,
  addPayslip,
  rolledBack,
  storageWith,
} from "./db-test-support";
import { INDEXED_TYPES } from "./file-words";
import { findInFiles } from "./find-in-files";
import { deleteLeftovers, indexWaitingFiles, MAX_ATTEMPTS } from "./indexer";
import type { Ocr } from "./ocr";

const HOUR = 60 * 60 * 1000;
const t = (key: string) => key;

describe.runIf(process.env.RUN_DB_TESTS === "1")("search in files", () => {
  afterAll(() => prisma.$disconnect());

  it("lets a member find the words of their own files, and of nobody else's", async () => {
    await rolledBack(async (tx) => {
      const members = await addFilesForEveryone(tx);
      // An app that ran on this database, as for `pnpm e2e`, has already read the seeded files.
      await tx.documentText.deleteMany();
      const documents = await tx.document.findMany({
        where: { type: { in: [...INDEXED_TYPES] } },
        select: { id: true, type: true, storageKey: true, ownerMemberId: true },
      });
      // A word that is only in this member's files, and one that is in every file.
      const secretOf = new Map(
        members.map(({ id }, index) => [id, `secret${"abcdefghijklm"[index]}zz`]),
      );
      const ownerOf = new Map(documents.map((file) => [file.storageKey, file.ownerMemberId!]));
      const { storage } = storageWith((key) => `${secretOf.get(ownerOf.get(key)!)} everywhere`);
      await indexWaitingFiles({ db: tx, storage });

      // Every kind of file is there, and for more than one owner, or this would prove nothing.
      for (const type of INDEXED_TYPES) {
        const owners = documents.filter((file) => file.type === type).map((f) => f.ownerMemberId);
        expect(new Set(owners).size, type).toBeGreaterThan(1);
      }

      const search = (viewer: SearchViewer, query: string) =>
        searchData({ viewer, query, locale: "en", t }, { db: tx as SearchDb });
      const ownGroups = {
        EMPLOYEE: ["my-declared-hours", "my-leave", "my-payslip"],
        CONTRACTOR: ["my-declared-hours", "my-invoice"],
      };

      for (const { id: memberId, currentProfile: profile, email } of members) {
        const viewer = { memberId, profile, isAdmin: false };
        const filesOf = (owner: string) => documents.filter((f) => f.ownerMemberId === owner);

        for (const other of members) {
          const groups = await search(viewer, secretOf.get(other.id)!);
          if (other.id !== memberId) {
            expect(groups, `${email} looks for ${other.email}`).toEqual([]);
            continue;
          }
          for (const { type, items } of groups) {
            expect(ownGroups[profile], email).toContain(type);
            for (const { hint } of items) expect(hint).toBe("AppShell.command.found.file");
          }
          const found = groups.reduce((sum, { total }) => sum + total, 0);
          expect(found, email).toBe(filesOf(memberId).length);
        }

        // A word of every file: still only as many rows as they have files.
        const everywhere = await search(viewer, "everywhere");
        const total = everywhere.reduce((sum, group) => sum + group.total, 0);
        expect(total, email).toBe(filesOf(memberId).length);

        // The query on its own, without the providers' `where` as a second barrier.
        for (const type of INDEXED_TYPES) {
          const inFile = await findInFiles(
            tx as SearchDb,
            { query: "everywhere", t },
            { type, whose: { memberId } },
          );
          const visible = documents.filter(({ id }) => inFile(id).text).map(({ id }) => id);
          const own = filesOf(memberId).filter((file) => file.type === type);
          expect(visible.sort(), `${email} ${type}`).toEqual(own.map(({ id }) => id).sort());
        }
      }

      // An admin finds each of them, under the person's own record.
      const admin: SearchViewer = {
        memberId: members.find(({ role }) => role === "ADMIN")!.id,
        profile: "EMPLOYEE",
        isAdmin: true,
      };
      for (const { id, currentProfile, displayName } of members) {
        const groups = (await search(admin, secretOf.get(id)!)).filter(
          ({ type }) => !type.startsWith("my-"),
        );
        const types = groups.map(({ type }) => type).sort();
        const expected = currentProfile === "EMPLOYEE" ? ["leave", "payslip"] : ["invoice"];
        for (const type of expected) expect(types, displayName).toContain(type);
        expect(JSON.stringify(groups)).not.toContain("secret");
      }
    });
  }, 60_000);

  it("forgets a file that is deleted and a person who is anonymized, at once", async () => {
    await rolledBack(async (tx) => {
      const [first, second] = await tx.member.findMany({
        where: { currentProfile: "EMPLOYEE" },
        orderBy: { email: "asc" },
      });
      const [deletedFile, keptFile] = [
        await addPayslip(tx, first!.id),
        await addPayslip(tx, second!.id),
      ];
      await indexWaitingFiles({ db: tx, storage: storageWith(() => "Findable").storage });
      const visible = async (whose: { memberId: string } | "everyone") => {
        const find = await findInFiles(
          tx as SearchDb,
          { query: "findable", t },
          { type: "PAYSLIP", whose },
        );
        return [deletedFile, keptFile].filter((id) => find(id).text);
      };
      expect(await visible("everyone")).toEqual([deletedFile, keptFile]);

      await tx.document.update({
        where: { id: deletedFile },
        data: { status: "DELETED", deletedAt: new Date() },
      });
      expect(await visible("everyone")).toEqual([keptFile]);
      expect(await visible({ memberId: first!.id })).toEqual([]);

      await tx.member.update({ where: { id: second!.id }, data: { anonymizedAt: new Date() } });
      expect(await visible("everyone")).toEqual([]);

      // The stored words go as well, and the files are not read again.
      await deleteLeftovers(tx);
      await indexWaitingFiles({ db: tx, storage: storageWith(() => "Findable").storage });
      expect(
        await tx.documentText.count({ where: { documentId: { in: [deletedFile, keptFile] } } }),
      ).toBe(0);
    });
  }, 60_000);

  it("stores no identifier of a payslip, and finds the rest of it with a Hungarian ending", async () => {
    await rolledBack(async (tx) => {
      const { id: memberId } = await tx.member.findFirstOrThrow({
        where: { currentProfile: "EMPLOYEE" },
      });
      const documentId = await addPayslip(tx, memberId);
      const text =
        "Teszt Elek (8123456786) TAJ 123 456 788 11773016-11111018 bruttó 987 654 prémium";
      await indexWaitingFiles({ db: tx, storage: storageWith(() => text).storage });

      const { words } = await tx.documentText.findUniqueOrThrow({ where: { documentId } });
      expect(words).toBe(" 654 987 brutto elek premium taj teszt ");
      const find = async (query: string) => {
        const inFile = await findInFiles(
          tx as SearchDb,
          { query, t },
          { type: "PAYSLIP", whose: "everyone" },
        );
        return inFile(documentId).text;
      };
      expect(await find("8123456786")).toBeUndefined();
      expect(await find("123 456 788")).toBeUndefined();
      expect(await find("prém")).toBe("prem");
      // "premium" is in the file; "remium" is only the middle of a word.
      expect(await find("prémiumot")).toBe("premium");
      expect(await find("rémium")).toBeUndefined();
      expect(await find("%")).toBeNull();
    });
  }, 60_000);

  it("reads pictures where it can, and catches up once it can", async () => {
    await rolledBack(async (tx) => {
      const [owner, other] = await tx.member.findMany({
        where: { currentProfile: "EMPLOYEE" },
        orderBy: { email: "asc" },
      });
      const { storage } = storageWith(() => "Letterhead");
      const photo = await addDocument(tx, owner!.id, "SICK_NOTE", "image/jpeg");
      const scan = await addDocument(tx, owner!.id, "HOURS_PROOF");
      const stored = (documentId: string) =>
        tx.documentText.findUniqueOrThrow({ where: { documentId } });

      await indexWaitingFiles({ db: tx, storage });
      expect(await stored(photo.id)).toMatchObject({ status: "NO_TEXT", error: "ocr_unavailable" });
      expect(await stored(scan.id)).toMatchObject({
        ...{ status: "READY", words: " letterhead ", error: "ocr_unavailable" },
      });

      const ocr = {
        readPhoto: vi.fn(async () => ({ text: "Lázas TAJ 128 456 7gg", failed: false })),
        readPages: vi.fn(async () => ({ text: "Atlas 128 456", failed: false })),
      };
      await indexWaitingFiles({ db: tx, storage, ocr });
      // A misread identifier has no right check digit any more, so no number of it is kept.
      expect(await stored(photo.id)).toMatchObject({ words: " lazas taj ", error: null });
      expect(await stored(scan.id)).toMatchObject({ words: " 128 456 atlas letterhead " });
      expect(ocr.readPages).toHaveBeenCalledWith(expect.anything(), [1]);

      // Read once, and found by its owner and by nobody else.
      const readings = ocr.readPhoto.mock.calls.length;
      await indexWaitingFiles({ db: tx, storage, ocr });
      expect(ocr.readPhoto).toHaveBeenCalledTimes(readings);
      const find = async (whose: { memberId: string } | "everyone") =>
        (await findInFiles(tx as SearchDb, { query: "lázas", t }, { type: "SICK_NOTE", whose }))(
          photo.id,
        ).text;
      expect(await find({ memberId: owner!.id })).toBe("lazas");
      expect(await find({ memberId: other!.id })).toBeUndefined();
      expect(await find("everyone")).toBe("lazas");

      // Too large for good, or not read this time.
      const again = async (readPhoto: Ocr["readPhoto"]) => {
        await tx.documentText.delete({ where: { documentId: photo.id } });
        await indexWaitingFiles({ db: tx, storage, ocr: { ...ocr, readPhoto } });
        return stored(photo.id);
      };
      expect(await again(async () => "too_large")).toMatchObject({
        ...{ status: "NO_TEXT", error: "too_large" },
      });
      expect(await again(async () => ({ text: "", failed: true }))).toMatchObject({
        ...{ status: "FAILED", error: "ocr" },
      });
    });
  }, 60_000);

  it("reads a file once, and retries a failed one a few times", async () => {
    await rolledBack(async (tx) => {
      const members = await tx.member.findMany({ take: 2, orderBy: { email: "asc" } });
      let now = Date.now();
      const run = (storage: () => ObjectStorage) =>
        indexWaitingFiles({ db: tx, storage, now: () => new Date(now) });
      const working = storageWith(() => "Readable");
      // The seeded files first, so that only the two below are counted.
      await run(working.storage);
      working.getObject.mockClear();

      const picture = await addDocument(tx, members[0]!.id, "SICK_NOTE", "image/png");
      const file = await addDocument(tx, members[1]!.id, "HOURS_PROOF");
      const getObject = vi.fn().mockRejectedValue(new Error("down"));
      const broken = () => ({ getObject }) as unknown as ObjectStorage;
      const stored = (documentId: string) =>
        tx.documentText.findUniqueOrThrow({ where: { documentId } });

      await run(broken);
      expect(await stored(picture.id)).toMatchObject({ status: "NO_TEXT", words: "" });
      expect(await stored(file.id)).toMatchObject({ status: "FAILED", error: "storage" });
      await run(broken);
      expect(getObject).toHaveBeenCalledTimes(1);

      for (let attempt = 2; attempt <= MAX_ATTEMPTS + 2; attempt += 1) {
        now += 2 * HOUR;
        await run(broken);
      }
      expect(getObject).toHaveBeenCalledTimes(MAX_ATTEMPTS);
      expect(await stored(file.id)).toMatchObject({ status: "FAILED", attempts: MAX_ATTEMPTS });

      // An app that dies while it reads a file has counted that attempt, and starts with another file.
      const fatal = await addDocument(tx, members[0]!.id, "HOURS_PROOF");
      let whileReading: unknown;
      await indexWaitingFiles({
        db: tx,
        storage: working.storage,
        now: () => new Date(now),
        extract: async () => {
          whileReading = await stored(fatal.id);
          await tx.document.update({
            where: { id: fatal.id },
            data: { status: "DELETED", deletedAt: new Date() },
          });
          return { status: "read", text: "Too late", scannedPages: [] };
        },
      });
      expect(whileReading).toMatchObject({ status: "FAILED", error: "interrupted", attempts: 1 });
      // Deleted meanwhile, so its words were not stored.
      expect(await stored(fatal.id)).toMatchObject({ status: "FAILED", words: "" });
      working.getObject.mockClear();

      // A newer extractor reads everything again, this one included.
      await tx.documentText.update({
        where: { documentId: file.id },
        data: { extractorVersion: 0 },
      });
      await run(working.storage);
      expect(await stored(file.id)).toMatchObject({
        ...{ status: "READY", words: " readable ", attempts: 1 },
      });
      now += 2 * HOUR;
      await run(working.storage);
      expect(working.getObject).toHaveBeenCalledTimes(1);
    });
  }, 60_000);
});
