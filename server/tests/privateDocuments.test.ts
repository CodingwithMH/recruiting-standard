import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  "postgresql://postgres:postgres@localhost:5432/recruiting_standard_test?schema=public";
process.env.JWT_SECRET = "test-only-secret-value-not-used-in-production-min-32-chars";

import {
  DocumentError,
  MAX_DOCUMENT_BYTES,
  assertStoredObjectMatchesDeclaration,
  documentMetadataSchema,
  evaluateDocumentAccess,
  fileSignatureMatches,
  getDocumentAccessUrl,
  getFileExtension,
  resolveDocumentExtension,
  type DocumentAccessContext,
  type DocumentRequester,
} from "../src/services/document.service.js";
import { prisma } from "../src/config/prisma.js";
import {
  PrivateStorageError,
  assertStorageKeyBelongsToProfile,
  buildDocumentStorageKey,
  documentStoragePrefix,
} from "../src/services/privateStorage.service.js";

const validDocument = {
  filename: "official-transcript.pdf",
  mimeType: "application/pdf",
  sizeBytes: 1024,
  type: "TRANSCRIPT" as const,
  title: "Official High School Transcript",
};

test("document metadata accepts PDF, JPEG, and PNG files within the size limit", () => {
  for (const sample of [
    validDocument,
    { ...validDocument, filename: "physical.JPG", mimeType: "image/jpeg" },
    { ...validDocument, filename: "report.png", mimeType: "image/png" },
  ]) {
    const parsed = documentMetadataSchema.safeParse(sample);
    assert.equal(parsed.success, true, JSON.stringify(parsed));
  }
});

test("document metadata rejects unsupported, mismatched, empty, and oversize files", () => {
  const unsupported = documentMetadataSchema.safeParse({
    ...validDocument,
    filename: "archive.zip",
    mimeType: "application/zip",
  });
  assert.equal(unsupported.success, false);

  const mismatched = documentMetadataSchema.safeParse({
    ...validDocument,
    filename: "transcript.exe",
  });
  assert.equal(mismatched.success, false);

  const noExtension = documentMetadataSchema.safeParse({
    ...validDocument,
    filename: "transcript",
  });
  assert.equal(noExtension.success, false);

  const empty = documentMetadataSchema.safeParse({
    ...validDocument,
    sizeBytes: 0,
  });
  assert.equal(empty.success, false);

  const oversize = documentMetadataSchema.safeParse({
    ...validDocument,
    sizeBytes: MAX_DOCUMENT_BYTES + 1,
  });
  assert.equal(oversize.success, false);

  const pathTraversal = documentMetadataSchema.safeParse({
    ...validDocument,
    filename: "../secret.pdf",
  });
  assert.equal(pathTraversal.success, false);
});

test("document extension resolution only trusts an allow-listed matching extension", () => {
  assert.equal(resolveDocumentExtension("Transcript.PDF", "application/pdf"), "pdf");
  assert.equal(resolveDocumentExtension("photo.jpeg", "image/jpeg"), "jpeg");
  assert.equal(getFileExtension("C:\\fakepath\\photo.png"), "png");
  assert.equal(getFileExtension("no-extension"), null);

  assert.throws(
    () => resolveDocumentExtension("photo.gif", "image/jpeg"),
    /does not match/
  );
  assert.throws(
    () => resolveDocumentExtension("photo.pdf", "application/zip"),
    /Unsupported document type/
  );
});

test("private storage keys are athlete-scoped, unique, and reject cross-profile reuse", () => {
  const profileA = "11111111-1111-4111-8111-111111111111";
  const profileB = "22222222-2222-4222-8222-222222222222";

  const first = buildDocumentStorageKey(profileA, "pdf");
  const second = buildDocumentStorageKey(profileA, "pdf");

  assert.ok(first.startsWith(documentStoragePrefix(profileA)));
  assert.ok(first.endsWith(".pdf"));
  assert.notEqual(first, second);
  assert.doesNotThrow(() =>
    assertStorageKeyBelongsToProfile(first, profileA)
  );

  assert.throws(
    () => assertStorageKeyBelongsToProfile(first, profileB),
    (err: unknown) =>
      err instanceof PrivateStorageError && err.statusCode === 403
  );

  assert.throws(
    () =>
      assertStorageKeyBelongsToProfile(
        `${documentStoragePrefix(profileA)}../another-athlete/file.pdf`,
        profileA
      ),
    (err: unknown) =>
      err instanceof PrivateStorageError && err.statusCode === 403
  );
});

const athleteUserId = "athlete-user";

function accessContext(
  overrides: Partial<DocumentAccessContext> = {}
): DocumentAccessContext {
  return {
    athleteUserId,
    athleteAccountActive: true,
    documentStatus: "APPROVED",
    athleteVerificationStatus: "APPROVED",
    parentLinkActive: false,
    schoolStatus: "APPROVED",
    subscriptionActive: true,
    ...overrides,
  };
}

const owner: DocumentRequester = {
  userId: athleteUserId,
  globalRole: "ATHLETE",
};
const admin: DocumentRequester = {
  userId: "admin-user",
  globalRole: "PLATFORM_ADMIN",
};
const linkedParent: DocumentRequester = {
  userId: "parent-user",
  globalRole: "PARENT",
};
const coach: DocumentRequester = {
  userId: "coach-user",
  globalRole: "SCHOOL_STAFF",
  schoolId: "school-a",
};

test("document owners and platform admins can always access their records", () => {
  assert.deepEqual(
    evaluateDocumentAccess(
      owner,
      accessContext({
        documentStatus: "PENDING",
        athleteVerificationStatus: "UNVERIFIED",
        athleteAccountActive: false,
      })
    ),
    { allowed: true, reason: "OWNER" }
  );

  assert.deepEqual(
    evaluateDocumentAccess(
      admin,
      accessContext({ athleteAccountActive: false })
    ),
    { allowed: true, reason: "PLATFORM_ADMIN" }
  );
});

test("parents require an active guardian link", () => {
  assert.deepEqual(
    evaluateDocumentAccess(linkedParent, accessContext({ parentLinkActive: true })),
    { allowed: true, reason: "PARENT_LINK" }
  );

  assert.deepEqual(
    evaluateDocumentAccess(linkedParent, accessContext({ parentLinkActive: false })),
    { allowed: false, reason: "PARENT_NOT_LINKED" }
  );
});

test("school staff can only read approved documents for approved athletes with an active subscription", () => {
  assert.deepEqual(evaluateDocumentAccess(coach, accessContext()), {
    allowed: true,
    reason: "SCHOOL_STAFF",
  });

  for (const [overrides, reason] of [
    [{ documentStatus: "PENDING" }, "DOCUMENT_NOT_APPROVED"],
    [{ documentStatus: "REJECTED" }, "DOCUMENT_NOT_APPROVED"],
    [{ athleteVerificationStatus: "PENDING" }, "ATHLETE_NOT_APPROVED"],
    [{ schoolStatus: "PENDING" }, "SCHOOL_NOT_APPROVED"],
    [{ schoolStatus: "SUSPENDED" }, "SCHOOL_NOT_APPROVED"],
    [{ subscriptionActive: false }, "SUBSCRIPTION_INACTIVE"],
  ] as const) {
    assert.deepEqual(evaluateDocumentAccess(coach, accessContext(overrides)), {
      allowed: false,
      reason,
    });
  }

  assert.deepEqual(
    evaluateDocumentAccess(
      { ...coach, schoolId: undefined },
      accessContext()
    ),
    { allowed: false, reason: "NO_SCHOOL" }
  );
});

test("inactive or unrelated accounts cannot access private documents", () => {
  assert.deepEqual(
    evaluateDocumentAccess(coach, accessContext({ athleteAccountActive: false })),
    { allowed: false, reason: "ATHLETE_INACTIVE" }
  );

  assert.deepEqual(
    evaluateDocumentAccess(
      { userId: "other", globalRole: "ATHLETE" },
      accessContext()
    ),
    { allowed: false, reason: "ROLE_NOT_ALLOWED" }
  );
});

test("a rejected document cannot be opened by school staff", () => {
  assert.deepEqual(
    evaluateDocumentAccess(coach, accessContext({ documentStatus: "REJECTED" })),
    { allowed: false, reason: "DOCUMENT_NOT_APPROVED" }
  );
});

test("malicious filenames are rejected and never become storage keys", () => {
  const rejectedFilenames = [
    "../etc/passwd.pdf",
    "..\\windows\\system32\\config.pdf",
    "folder/transcript.pdf",
    "transcript.pdf\u0000.exe",
    `${"a".repeat(256)}.pdf`,
  ];

  for (const filename of rejectedFilenames) {
    const parsed = documentMetadataSchema.safeParse({
      ...validDocument,
      filename,
    });
    assert.equal(parsed.success, false, `expected rejection for ${filename}`);
  }

  const encodedTraversal = documentMetadataSchema.safeParse({
    ...validDocument,
    filename: "%2e%2e%2fsecret.pdf",
  });
  const profileId = "11111111-1111-4111-8111-111111111111";
  const key = buildDocumentStorageKey(profileId, "pdf");

  assert.ok(key.startsWith(documentStoragePrefix(profileId)));
  assert.equal(key.includes("secret"), false);
  if (encodedTraversal.success) {
    assert.equal(encodedTraversal.data.filename, "%2e%2e%2fsecret.pdf");
  }
});

test("server-side stored object checks reject oversized and mislabeled uploads", () => {
  assert.doesNotThrow(() =>
    assertStoredObjectMatchesDeclaration({
      declaredMimeType: "application/pdf",
      declaredSizeBytes: 1024,
      storedContentType: "application/pdf",
      storedContentLength: 1024,
    })
  );

  assert.throws(
    () =>
      assertStoredObjectMatchesDeclaration({
        declaredMimeType: "application/pdf",
        declaredSizeBytes: 1024,
        storedContentType: "application/pdf",
        storedContentLength: MAX_DOCUMENT_BYTES + 1,
      }),
    (err: unknown) => err instanceof DocumentError && err.statusCode === 400
  );

  assert.throws(
    () =>
      assertStoredObjectMatchesDeclaration({
        declaredMimeType: "application/pdf",
        declaredSizeBytes: 1024,
        storedContentType: "application/zip",
        storedContentLength: 1024,
      }),
    (err: unknown) => err instanceof DocumentError && err.statusCode === 400
  );

  assert.throws(
    () =>
      assertStoredObjectMatchesDeclaration({
        declaredMimeType: "application/pdf",
        declaredSizeBytes: 1024,
        storedContentType: undefined,
        storedContentLength: 1024,
      }),
    (err: unknown) => err instanceof DocumentError && err.statusCode === 400
  );
});

test("uploaded file signatures are validated server-side", () => {
  const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e]);
  const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]);
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const zip = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]);
  const html = new TextEncoder().encode("<html><script>alert(1)</script>");

  assert.equal(fileSignatureMatches(pdf, "application/pdf"), true);
  assert.equal(fileSignatureMatches(jpeg, "image/jpeg"), true);
  assert.equal(fileSignatureMatches(png, "image/png"), true);

  assert.equal(fileSignatureMatches(pdf, "image/png"), false);
  assert.equal(fileSignatureMatches(zip, "application/pdf"), false);
  assert.equal(fileSignatureMatches(html, "application/pdf"), false);
  assert.equal(fileSignatureMatches(zip, "application/zip"), false);
});

test("deleted documents are no longer accessible", async () => {
  const original = prisma.document.findUnique;
  prisma.document.findUnique = (async () =>
    null) as typeof prisma.document.findUnique;

  try {
    await assert.rejects(
      () =>
        getDocumentAccessUrl(
          { userId: athleteUserId, globalRole: "ATHLETE" },
          "deleted-document"
        ),
      (err: unknown) => err instanceof DocumentError && err.statusCode === 404
    );
  } finally {
    prisma.document.findUnique = original;
  }
});
