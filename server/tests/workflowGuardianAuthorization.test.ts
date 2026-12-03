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

function statusOf(err: unknown): number | undefined {
  return (err as { statusCode?: number }).statusCode;
}

test("guardian authorization creation stores only a hashed token with a 7-day expiry", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { LEGAL_VERSIONS } = await import("../src/config/legal.js");
  const { hashResetToken } = await import("../src/utils/resetToken.js");
  const { createGuardianAuthorization, GUARDIAN_AUTHORIZATION_TTL_MS, confirmGuardianAuthorization, getGuardianAuthorizationForToken, hasAuthorizedGuardianAuthorization } = await import("../src/services/guardianAuthorization.service.js");

  let createData: AnyRecord | undefined;

  const tx = {
    guardianAuthorization: {
      create: async (args: { data?: AnyRecord }) => {
        createData = args.data;
        return { id: "auth-1", ...args.data };
      },
    },
  };

  const before = Date.now();
  const created = await createGuardianAuthorization(
    "athlete-1",
    {
      guardianName: "  Pat Guardian  ",
      guardianEmail: "Guardian@Example.COM",
      athleteName: "  Avery Athlete  ",
    },
    tx as never
  );

  assert.match(created.token, /^[a-f0-9]{64}$/);
  assert.equal(created.status, "PENDING");
  assert.equal(created.guardianName, "Pat Guardian");
  assert.equal(created.athleteName, "Avery Athlete");
  assert.equal(created.guardianEmail, "Guardian@Example.COM");

  assert.equal(createData?.userId, "athlete-1");
  assert.equal(createData?.guardianName, "Pat Guardian");
  assert.equal(createData?.guardianEmail, "guardian@example.com");
  assert.equal(createData?.tokenHash, hashResetToken(created.token));
  assert.notEqual(createData?.tokenHash, created.token);
  assert.equal(createData?.version, LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION);

  const expiresAt = createData?.expiresAt as Date;
  const expected = before + GUARDIAN_AUTHORIZATION_TTL_MS;
  assert.ok(Math.abs(expiresAt.getTime() - expected) < 5_000);
});

test("guardian authorization lookup rejects unknown and expired tokens", async () => {
  const { createGuardianAuthorization, getGuardianAuthorizationForToken, hasAuthorizedGuardianAuthorization } = await import("../src/services/guardianAuthorization.service.js");
  const { LEGAL_VERSIONS } = await import("../src/config/legal.js");

  await withMocks(
    { guardianAuthorization: { findUnique: async () => null } },
    async () => {
      await assert.rejects(
        () => getGuardianAuthorizationForToken("a".repeat(64)),
        (err) => statusOf(err) === 404
      );
    }
  );

  let expiredUpdate: AnyRecord | undefined;

  await withMocks(
    {
      guardianAuthorization: {
        findUnique: async () => ({
          id: "auth-1",
          status: "PENDING",
          expiresAt: new Date(Date.now() - 1_000),
          version: LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION,
          authorizedAt: null,
          guardianName: "Pat",
          guardianEmail: "pat@example.com",
          user: {},
        }),
        update: async (args: { data?: AnyRecord }) => {
          expiredUpdate = args.data;
          return {};
        },
      },
    },
    async () => {
      await assert.rejects(
        () => getGuardianAuthorizationForToken("b".repeat(64)),
        (err) => statusOf(err) === 410
      );
      assert.equal(expiredUpdate?.status, "EXPIRED");
    }
  );

  const validRecord = {
    id: "auth-2",
    status: "AUTHORIZED",
    expiresAt: new Date(Date.now() - 1_000),
    authorizationVersion: LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION,
    authorizedAt: new Date(),
    guardianName: "Pat",
    guardianEmail: "pat@example.com",
    user: {},
  };

  await withMocks(
    { guardianAuthorization: { findUnique: async () => validRecord } },
    async () => {
      const record = await getGuardianAuthorizationForToken("c".repeat(64));
      assert.equal(record.id, "auth-2");
    }
  );

  await withMocks(
    { guardianAuthorization: { findUnique: async () => validRecord } },
    async () => {
      assert.equal(await hasAuthorizedGuardianAuthorization("athlete-1"), true);
    }
  );
});

test("guardian authorization confirmation handles each lifecycle state", async () => {
  const { LEGAL_VERSIONS } = await import("../src/config/legal.js");
  const { confirmGuardianAuthorization } = await import("../src/services/guardianAuthorization.service.js");

  await withMocks(
    { guardianAuthorization: { findUnique: async () => null } },
    async () => {
      await assert.rejects(
        () =>
          confirmGuardianAuthorization({
            token: "d".repeat(64),
            authorizationAccepted: true,
          }),
        (err) => statusOf(err) === 404
      );
    }
  );

  await withMocks(
    {
      guardianAuthorization: {
        findUnique: async () => ({
          id: "auth-1",
          status: "AUTHORIZED",
          version: LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION,
          expiresAt: new Date(),
          userId: "athlete-1",
        }),
      },
    },
    async () => {
      const result = await confirmGuardianAuthorization({
        token: "e".repeat(64),
        authorizationAccepted: true,
      });
      assert.equal(result.status, "AUTHORIZED");
    }
  );

  for (const status of ["EXPIRED", "REVOKED"]) {
    await withMocks(
      {
        guardianAuthorization: {
          findUnique: async () => ({
            id: "auth-1",
            status,
            version: LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION,
            expiresAt: new Date(),
            userId: "athlete-1",
          }),
        },
      },
      async () => {
        await assert.rejects(
          () =>
            confirmGuardianAuthorization({
              token: "f".repeat(64),
              authorizationAccepted: true,
            }),
          (err) => statusOf(err) === 409
        );
      }
    );
  }

  let expiryUpdate: AnyRecord | undefined;

  await withMocks(
    {
      guardianAuthorization: {
        findUnique: async () => ({
          id: "auth-expired",
          status: "PENDING",
          version: LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION,
          expiresAt: new Date(Date.now() - 1_000),
          userId: "athlete-1",
        }),
        update: async (args: { data?: AnyRecord }) => {
          expiryUpdate = args.data;
          return {};
        },
      },
    },
    async () => {
      await assert.rejects(
        () =>
          confirmGuardianAuthorization({
            token: "1".repeat(64),
            authorizationAccepted: true,
          }),
        (err) => statusOf(err) === 410
      );
      assert.equal(expiryUpdate?.status, "EXPIRED");
    }
  );

  await withMocks(
    {
      guardianAuthorization: {
        findUnique: async () => ({
          id: "auth-version",
          status: "PENDING",
          version: LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION,
          expiresAt: new Date(Date.now() + 60_000),
          userId: "athlete-1",
        }),
      },
    },
    async () => {
      await assert.rejects(
        () =>
          confirmGuardianAuthorization({
            token: "2".repeat(64),
            authorizationAccepted: true,
            version: "stale-policy-version",
          }),
        (err) => statusOf(err) === 409
      );
    }
  );

  let confirmUpdate: AnyRecord | undefined;

  await withMocks(
    {
      guardianAuthorization: {
        findUnique: async () => ({
          id: "auth-confirm",
          status: "PENDING",
          version: LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION,
          expiresAt: new Date(Date.now() + 60_000),
          userId: "athlete-1",
        }),
        update: async (args: { data?: AnyRecord }) => {
          confirmUpdate = args.data;
          return { id: "auth-confirm", ...args.data };
        },
      },
    },
    async () => {
      const result = await confirmGuardianAuthorization({
        token: "3".repeat(64),
        authorizationAccepted: true,
        version: LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION,
      });
      assert.equal(result.status, "AUTHORIZED");
      assert.equal(confirmUpdate?.status, "AUTHORIZED");
      assert.equal(confirmUpdate?.authorizationVersion, LEGAL_VERSIONS.GUARDIAN_AUTHORIZATION);
      assert.ok(confirmUpdate?.authorizedAt instanceof Date);
    }
  );
});

test("only a current authorized guardian record satisfies consent", async () => {
  const { hasAuthorizedGuardianAuthorization } = await import("../src/services/guardianAuthorization.service.js");

  const cases: Array<{ status: string; version: string } | null> = [
    null,
    { status: "PENDING", version: "enrollment-verification-v1" },
    { status: "AUTHORIZED", version: "old-version" },
  ];

  for (const record of cases) {
    await withMocks(
      { guardianAuthorization: { findUnique: async () => record } },
      async () => {
        assert.equal(await hasAuthorizedGuardianAuthorization("athlete-1"), false);
      }
    );
  }
});