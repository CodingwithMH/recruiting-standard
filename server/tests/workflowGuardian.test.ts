import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  "postgresql://postgres:postgres@localhost:5432/recruiting_standard_test?schema=public";
process.env.JWT_SECRET = "test-only-secret-value-not-used-in-production-min-32-chars";



type AnyRecord = Record<string, unknown>;

async function withMocks<T>(
  mocks: Record<string, Record<string, unknown>>,
  fn: () => Promise<T>
): Promise<T> {
  const { prisma } = await import("../src/config/prisma.js");
  const dbLocal = prisma as unknown as Record<string, Record<string, unknown>>;
  const originals: Array<[Record<string, unknown>, string, unknown]> = [];

  for (const [model, methods] of Object.entries(mocks)) {
    for (const [method, impl] of Object.entries(methods)) {
      originals.push([dbLocal[model], method, dbLocal[model][method]]);
      dbLocal[model][method] = impl;
    }
  }

  try {
    return await fn();
  } finally {
    for (const [target, method, original] of originals) {
      target[method] = original;
    }
  }
}

const parent = {
  id: "parent-1",
  email: "parent@example.com",
  firstName: "Pat",
  lastName: "Parent",
  globalRole: "PARENT",
  status: "ACTIVE",
};

const athlete = {
  id: "athlete-1",
  email: "athlete@example.com",
  firstName: "Avery",
  lastName: "Athlete",
  globalRole: "ATHLETE",
  status: "ACTIVE",
};

function userLookup(overrides: { parent?: AnyRecord; athlete?: AnyRecord } = {}) {
  const parentRecord = overrides.parent ?? parent;
  const athleteRecord = overrides.athlete ?? athlete;

  return async (args: { where?: { id?: string; email?: string } }) => {
    if (args.where?.id) {
      return args.where.id === parentRecord.id ? parentRecord : null;
    }
    if (args.where?.email) {
      return args.where.email === athleteRecord.email ? athleteRecord : null;
    }
    return null;
  };
}

function statusOf(err: unknown): number | undefined {
  return (err as { statusCode?: number }).statusCode;
}

test("guardian link request enforces parent role, athlete existence, and duplicate rules", async () => {
  const { grantGuardianConsent, listGuardianLinks, requestGuardianLink, respondToGuardianLink, revokeAthleteGuardianLink, revokeGuardianLink, withdrawGuardianConsent } = await import("../src/services/guardian.service.js");
  const { prisma } = await import("../src/config/prisma.js");
  const findUnique = async (args: { where?: { id?: string } }) => {
    if (args.where?.id === parent.id) {
      return { ...parent, globalRole: "SCHOOL_STAFF" };
    }
    return null;
  };

  await withMocks(
    { user: { findUnique } },
    async () => {
      await assert.rejects(
        () =>
          requestGuardianLink(parent.id, {
            athleteEmail: athlete.email,
          }),
        (err) => statusOf(err) === 403
      );
    }
  );

  await withMocks(
    {
      user: {
        findUnique: async (args: { where?: { id?: string; email?: string } }) =>
          args.where?.id ? parent : null,
      },
    },
    async () => {
      await assert.rejects(
        () =>
          requestGuardianLink(parent.id, {
            athleteEmail: "missing@example.com",
          }),
        (err) => statusOf(err) === 404
      );
    }
  );

  const selfLookup = userLookup({
    athlete: { ...athlete, id: parent.id, email: "self@example.com" },
  });

  await withMocks(
    { user: { findUnique: selfLookup } },
    async () => {
      await assert.rejects(
        () =>
          requestGuardianLink(parent.id, {
            athleteEmail: "self@example.com",
          }),
        (err) => statusOf(err) === 400
      );
    }
  );

  for (const existingStatus of ["ACTIVE", "PENDING"]) {
    await withMocks(
      {
        user: { findUnique: userLookup() },
        parentAthleteLink: {
          findUnique: async () => ({ id: "link-1", status: existingStatus }),
        },
      },
      async () => {
        await assert.rejects(
          () =>
            requestGuardianLink(parent.id, {
              athleteEmail: athlete.email,
            }),
          (err) => statusOf(err) === 409
        );
      }
    );
  }
});

test("guardian link request creates a pending link and revives a revoked one", async () => {
  const { grantGuardianConsent, listGuardianLinks, requestGuardianLink, respondToGuardianLink, revokeAthleteGuardianLink, revokeGuardianLink, withdrawGuardianConsent } = await import("../src/services/guardian.service.js");
  let createData: AnyRecord | undefined;
  let updateData: AnyRecord | undefined;

  await withMocks(
    {
      user: { findUnique: userLookup() },
      parentAthleteLink: {
        findUnique: async () => null,
        create: async (args: { data?: AnyRecord }) => {
          createData = args.data;
          return { id: "link-new", status: "PENDING", ...args.data };
        },
      },
    },
    async () => {
      const link = await requestGuardianLink(parent.id, {
        athleteEmail: athlete.email.toUpperCase(),
      });
      assert.equal(link.id, "link-new");
      assert.equal(createData?.parentUserId, parent.id);
      assert.equal(createData?.athleteUserId, athlete.id);
    }
  );

  await withMocks(
    {
      user: { findUnique: userLookup() },
      parentAthleteLink: {
        findUnique: async () => ({ id: "link-old", status: "REVOKED" }),
        update: async (args: { data?: AnyRecord }) => {
          updateData = args.data;
          return { id: "link-old", ...args.data };
        },
      },
    },
    async () => {
      await requestGuardianLink(parent.id, {
        athleteEmail: athlete.email,
      });
      assert.equal(updateData?.status, "PENDING");
      assert.equal(updateData?.respondedAt, null);
      assert.equal(updateData?.consentGrantedAt, null);
      assert.equal(updateData?.consentRevokedAt, null);
      assert.equal(updateData?.consentVersion, null);
    }
  );
});

test("guardian link list hides profile data until the athlete approves", async () => {
  const { grantGuardianConsent, listGuardianLinks, requestGuardianLink, respondToGuardianLink, revokeAthleteGuardianLink, revokeGuardianLink, withdrawGuardianConsent } = await import("../src/services/guardian.service.js");
  const now = new Date();

  await withMocks(
    {
      parentAthleteLink: {
        findMany: async () => [
          {
            id: "pending-link",
            status: "PENDING",
            athleteUserId: "athlete-pending",
            athlete: { ...athlete, id: "athlete-pending" },
            respondedAt: null,
            createdAt: now,
            consentGrantedAt: null,
            consentRevokedAt: null,
            consentVersion: null,
          },
          {
            id: "active-link",
            status: "ACTIVE",
            athleteUserId: "athlete-active",
            athlete: { ...athlete, id: "athlete-active" },
            respondedAt: now,
            createdAt: now,
            consentGrantedAt: now,
            consentRevokedAt: null,
            consentVersion: "enrollment-verification-v1",
          },
        ],
      },
      athleteProfile: {
        findMany: async () => [
          {
            userId: "athlete-active",
            primarySport: "Basketball",
            graduationYear: 2027,
            completionPercentage: 85,
            verificationStatus: "APPROVED",
            verifiedAt: now,
            user: { dateOfBirth: new Date("2010-01-01") },
          },
        ],
      },
    },
    async () => {
      const links = await listGuardianLinks(parent.id);
      assert.equal(links.length, 2);

      const pending = links.find((link) => link.id === "pending-link");
      assert.equal(pending?.athlete.athleteProfile, null);
      assert.equal(pending?.consentRecorded, false);

      const active = links.find((link) => link.id === "active-link");
      assert.equal(active?.athlete.athleteProfile?.primarySport, "Basketball");
      assert.equal(active?.athlete.athleteProfile?.verificationStatus, "APPROVED");
      assert.equal(active?.athlete.athleteProfile?.isMinor, true);
      assert.equal(active?.consentRecorded, true);
    }
  );
});

test("athletes can approve or reject a pending guardian link", async () => {
  const { grantGuardianConsent, listGuardianLinks, requestGuardianLink, respondToGuardianLink, revokeAthleteGuardianLink, revokeGuardianLink, withdrawGuardianConsent } = await import("../src/services/guardian.service.js");
  for (const action of ["approve", "reject"] as const) {
    let updateData: AnyRecord | undefined;

    await withMocks(
      {
        parentAthleteLink: {
          findFirst: async () => ({ id: "link-1" }),
          update: async (args: { data?: AnyRecord }) => {
            updateData = args.data;
            return { id: "link-1", ...args.data, parent: athlete };
          },
        },
      },
      async () => {
        const result = await respondToGuardianLink(athlete.id, "link-1", action);
        assert.equal(result.id, "link-1");
        assert.equal(
          updateData?.status,
          action === "approve" ? "ACTIVE" : "REJECTED"
        );
        assert.ok(updateData?.respondedAt instanceof Date);
      }
    );
  }

  await withMocks(
    { parentAthleteLink: { findFirst: async () => null } },
    async () => {
      await assert.rejects(
        () => respondToGuardianLink(athlete.id, "missing", "approve"),
        (err) => statusOf(err) === 404
      );
    }
  );
});

test("guardian consent must be granted on an active link exactly once", async () => {
  const { grantGuardianConsent, listGuardianLinks, requestGuardianLink, respondToGuardianLink, revokeAthleteGuardianLink, revokeGuardianLink, withdrawGuardianConsent } = await import("../src/services/guardian.service.js");
  let updateData: AnyRecord | undefined;
  const grantedAt = new Date();

  await withMocks(
    {
      parentAthleteLink: {
        findFirst: async () => ({
          id: "link-1",
          athleteUserId: athlete.id,
          consentGrantedAt: null,
          consentRevokedAt: null,
        }),
        update: async (args: { data?: AnyRecord }) => {
          updateData = args.data;
          return { id: "link-1", ...args.data, athlete };
        },
      },
    },
    async () => {
      const result = await grantGuardianConsent(parent.id, "link-1");
      assert.equal(result.consentRecorded, true);
      assert.ok(updateData?.consentGrantedAt instanceof Date);
      assert.equal(updateData?.consentRevokedAt, null);
      assert.equal(updateData?.consentVersion, "enrollment-verification-v1");
    }
  );

  await withMocks(
    {
      parentAthleteLink: {
        findFirst: async () => ({
          id: "link-1",
          athleteUserId: athlete.id,
          consentGrantedAt: grantedAt,
          consentRevokedAt: null,
        }),
      },
    },
    async () => {
      await assert.rejects(
        () => grantGuardianConsent(parent.id, "link-1"),
        (err) => statusOf(err) === 409
      );
    }
  );

  await withMocks(
    { parentAthleteLink: { findFirst: async () => null } },
    async () => {
      await assert.rejects(
        () => grantGuardianConsent(parent.id, "missing"),
        (err) => statusOf(err) === 404
      );
    }
  );
});

test("guardian consent can be withdrawn, revoking the linked verification", async () => {
  const { grantGuardianConsent, listGuardianLinks, requestGuardianLink, respondToGuardianLink, revokeAthleteGuardianLink, revokeGuardianLink, withdrawGuardianConsent } = await import("../src/services/guardian.service.js");
  let updateData: AnyRecord | undefined;

  await withMocks(
    {
      parentAthleteLink: {
        findFirst: async () => ({ id: "link-1", athleteUserId: athlete.id }),
        update: async (args: { data?: AnyRecord }) => {
          updateData = args.data;
          return { id: "link-1", ...args.data, athlete };
        },
      },
      athleteProfile: { findUnique: async () => null },
    },
    async () => {
      const result = await withdrawGuardianConsent(parent.id, "link-1");
      assert.equal(result.consentRecorded, false);
      assert.ok(updateData?.consentRevokedAt instanceof Date);
    }
  );

  await withMocks(
    { parentAthleteLink: { findFirst: async () => null } },
    async () => {
      await assert.rejects(
        () => withdrawGuardianConsent(parent.id, "missing"),
        (err) => statusOf(err) === 404
      );
    }
  );
});

test("parent and athlete can revoke guardian links", async () => {
  const { grantGuardianConsent, listGuardianLinks, requestGuardianLink, respondToGuardianLink, revokeAthleteGuardianLink, revokeGuardianLink, withdrawGuardianConsent } = await import("../src/services/guardian.service.js");
  let parentUpdate: AnyRecord | undefined;

  await withMocks(
    {
      parentAthleteLink: {
        findFirst: async () => ({
          id: "link-1",
          athleteUserId: athlete.id,
          consentGrantedAt: new Date(),
        }),
        update: async (args: { data?: AnyRecord }) => {
          parentUpdate = args.data;
          return { id: "link-1", ...args.data };
        },
      },
      athleteProfile: { findUnique: async () => null },
    },
    async () => {
      const result = await revokeGuardianLink(parent.id, "link-1");
      assert.equal(result.status, "REVOKED");
      assert.equal(parentUpdate?.status, "REVOKED");
      assert.ok(parentUpdate?.consentRevokedAt instanceof Date);
    }
  );

  let athleteUpdate: AnyRecord | undefined;

  await withMocks(
    {
      parentAthleteLink: {
        findFirst: async () => ({ id: "link-2", consentGrantedAt: null }),
        update: async (args: { data?: AnyRecord }) => {
          athleteUpdate = args.data;
          return { id: "link-2", ...args.data };
        },
      },
      athleteProfile: { findUnique: async () => null },
    },
    async () => {
      const result = await revokeAthleteGuardianLink(athlete.id, "link-2");
      assert.equal(result.status, "REVOKED");
      assert.equal(athleteUpdate?.status, "REVOKED");
      assert.equal(athleteUpdate?.consentRevokedAt, undefined);
    }
  );

  await withMocks(
    { parentAthleteLink: { findFirst: async () => null } },
    async () => {
      await assert.rejects(
        () => revokeGuardianLink(parent.id, "missing"),
        (err) => statusOf(err) === 404
      );
      await assert.rejects(
        () => revokeAthleteGuardianLink(athlete.id, "missing"),
        (err) => statusOf(err) === 404
      );
    }
  );
});
