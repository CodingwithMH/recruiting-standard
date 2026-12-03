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

  const originalTransaction = dbLocal.$transaction;
  dbLocal.$transaction = async (arg: unknown) => {
    if (typeof arg === "function") {
      return await (arg as (tx: unknown) => Promise<unknown>)(dbLocal);
    }
    if (Array.isArray(arg)) {
      return Promise.all(arg as Promise<unknown>[]);
    }
    return arg;
  };

  try {
    return await fn();
  } finally {
    for (const [target, method, original] of originals) {
      target[method] = original;
    }
    dbLocal.$transaction = originalTransaction;
  }
}

function statusOf(err: unknown): number | undefined {
  return (err as { statusCode?: number }).statusCode;
}

test("register creates an account when legal consent is current", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { LEGAL_VERSIONS } = await import("../src/config/legal.js");
  const { registerUser } = await import("../src/services/auth.service.js");

  let createData: AnyRecord | undefined;

  const created = await withMocks(
    {
      user: {
        findUnique: async () => null,
        create: async (args: { data?: AnyRecord }) => {
          createData = args.data;
          return { id: "user-new", ...args.data };
        },
      },
      legalAcceptance: { createMany: async () => ({}) },
    },
    async () => {
      const result = await registerUser({
        email: "  Parent@Example.com  ",
        password: "Password123!",
        firstName: "Pat",
        lastName: "Parent",
        globalRole: "PARENT",
        acceptTerms: true,
        termsVersion: LEGAL_VERSIONS.TERMS_OF_USE,
        privacyPolicyVersion: LEGAL_VERSIONS.PRIVACY_POLICY,
      } as never);
      return result;
    }
  );

  assert.equal(String(created.user.email).trim().toLowerCase(), "parent@example.com");
  assert.equal(String(createData?.email).trim().toLowerCase(), "parent@example.com");
  assert.equal(createData?.globalRole, "PARENT");
  assert.equal(createData?.status, "ACTIVE");
  assert.ok(typeof createData?.passwordHash === "string");
});

test("register rejects stale legal versions and missing consent", async () => {
  const { registerUser } = await import("../src/services/auth.service.js");

  await assert.rejects(
    () =>
      registerUser({
        email: "parent@example.com",
        password: "Password123!",
        firstName: "Pat",
        lastName: "Parent",
        globalRole: "PARENT",
        acceptTerms: true,
        termsVersion: "stale-version",
        privacyPolicyVersion: "stale-version",
      } as never),
    (err) => statusOf(err) === 409
  );

  await assert.rejects(
    () =>
      registerUser({
        email: "parent@example.com",
        password: "Password123!",
        firstName: "Pat",
        lastName: "Parent",
        globalRole: "PARENT",
        acceptTerms: false,
      } as never),
    (err) => statusOf(err) === 400
  );
});

test("athlete registration enforces age window and approved school", async () => {
  const { registerUser } = await import("../src/services/auth.service.js");

  async function registerAthlete(input: Record<string, unknown>) {
    let schoolLookup: Record<string, unknown> | undefined;

    const result = await withMocks(
      {
        user: {
          findUnique: async () => null,
          create: async (args: { data?: AnyRecord }) => ({ id: "user-athlete", ...args.data }),
        },
        school: {
          findFirst: async (args: { where?: Record<string, unknown> }) => {
            schoolLookup = args;
            const or = (args.where?.OR ?? []) as Array<Record<string, unknown>>;
            const internal = or.find(
              (entry) => (entry as Record<string, unknown>).id?.equals === "school-a"
            ) as Record<string, unknown> | undefined;
            const permanent = or.find(
              (entry) => (entry as Record<string, unknown>).schoolId?.equals === "SCH-10001"
            ) as Record<string, unknown> | undefined;
            const school = internal ?? permanent;
            if (!school) return null;
            return {
              id: "school-a",
              schoolId: "SCH-10001",
              name: "School A",
              status: "APPROVED",
            };
          },
        },
      },
      async () => registerUser(input as never)
    );

    return { result, schoolLookup };
  }

  await assert.rejects(
    () =>
      registerAthlete({
        email: "athlete@example.com",
        password: "Password123!",
        firstName: "Avery",
        lastName: "Athlete",
        globalRole: "ATHLETE",
        acceptTerms: true,
        dateOfBirth: undefined,
        schoolId: "SCH-10001",
      } as never),
    (err) => statusOf(err) === 400
  );

  await assert.rejects(
    () =>
      registerAthlete({
        email: "athlete@example.com",
        password: "Password123!",
        firstName: "Avery",
        lastName: "Athlete",
        globalRole: "ATHLETE",
        acceptTerms: true,
        dateOfBirth: "2015-01-01",
        schoolId: "SCH-10001",
      } as never),
    (err) => statusOf(err) === 400
  );

  await assert.rejects(
    () =>
      registerAthlete({
        email: "athlete@example.com",
        password: "Password123!",
        firstName: "Avery",
        lastName: "Athlete",
        globalRole: "ATHLETE",
        acceptTerms: true,
        dateOfBirth: "2010-05-05",
        schoolId: "SCH-99999",
      } as never),
    (err) => statusOf(err) === 404
  );
});

test("login issues tokens for an active athlete and rejects invalid credentials", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { loginUser } = await import("../src/services/auth.service.js");
  const { hashPassword } = await import("../src/utils/password.js");

  const user = {
    id: "athlete-1",
    email: "athlete@example.com",
    passwordHash: await hashPassword("Password123!"),
    status: "ACTIVE",
    globalRole: "ATHLETE",
    tokenVersion: 0,
    memberships: [],
  };

  const loggedIn = await withMocks(
    { user: { findUnique: async () => user } },
    async () => loginUser({ email: "athlete@example.com", password: "Password123!" })
  );

  assert.equal(typeof loggedIn.token, "string");
  assert.equal(loggedIn.user.email, "athlete@example.com");

  const badUser = { ...user, passwordHash: await hashPassword("DifferentPassword123!") };
  await assert.rejects(
    () =>
      withMocks(
        { user: { findUnique: async () => badUser } },
        async () => loginUser({ email: "athlete@example.com", password: "Password123!" })
      ),
    (err) => statusOf(err) === 400 || statusOf(err) === 401
  );
});

test("logout revokes sessions and me returns the authenticated user", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { getMe, logoutUser } = await import("../src/services/auth.service.js");

  const user = {
    id: "athlete-1",
    email: "athlete@example.com",
    firstName: "Avery",
    lastName: "Athlete",
    phone: null,
    globalRole: "ATHLETE",
    schoolId: "school-a",
    status: "ACTIVE",
    createdAt: new Date(),
    memberships: [],
  };

  const logout = await withMocks(
    { user: { update: async (args: { data?: AnyRecord }) => ({ id: "athlete-1", ...args.data }) } },
    async () => logoutUser("athlete-1")
  );
  assert.equal(logout.message, "You have been signed out successfully.");

  const me = await withMocks(
    { user: { findUnique: async () => user } },
    async () => getMe("athlete-1")
  );
  assert.equal(me.id, "athlete-1");
});

test("password reset consumes a single valid token", async () => {
  const { hashResetToken } = await import("../src/utils/resetToken.js");
  const { prisma } = await import("../src/config/prisma.js");
  const { resetPassword } = await import("../src/services/auth.service.js");

  const tokenHash = hashResetToken("valid-token");
  const record = {
    id: "reset-1",
    tokenHash,
    expiresAt: new Date(Date.now() + 60_000),
    usedAt: null,
    userId: "athlete-1",
    user: { id: "athlete-1", status: "ACTIVE" },
  };

  const reset = await withMocks(
    {
      passwordResetToken: {
        findUnique: async () => record,
        update: async (args: { data?: AnyRecord }) => ({ id: "reset-1", ...args.data }),
        deleteMany: async () => ({}),
      },
      user: { update: async (args: { data?: AnyRecord }) => ({ id: "athlete-1", ...args.data }) },
    },
    async () => resetPassword({ token: "valid-token", password: "NewPassword123!" })
  );
  assert.equal(reset.message, "Your password has been reset successfully.");

  await withMocks(
    { passwordResetToken: { findUnique: async () => null } },
    async () => {
      await assert.rejects(
        () => resetPassword({ token: "bad-token", password: "NewPassword123!" }),
        (err) => statusOf(err) === 400
      );
    }
  );
});