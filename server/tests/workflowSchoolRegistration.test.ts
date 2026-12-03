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

test("school registration schema requires core fields and explicit terms acceptance", async () => {
  const { schoolRegistrationSchema } = await import("../src/services/school.service.js");

  const valid = schoolRegistrationSchema.safeParse({
    schoolName: "Riverside Academy",
    athleticDirectorName: "Pat Director",
    contactEmail: "director@riverside.edu",
    contactPhone: "5125550100",
    address: "100 River Road",
    city: "Austin",
    provinceRegion: "Texas",
    postalCode: "78701",
    password: "Password123!",
    acceptTerms: true,
  });

  assert.equal(valid.success, true);

  const missingName = schoolRegistrationSchema.safeParse({
    athleticDirectorName: "Pat Director",
    contactEmail: "director@riverside.edu",
    contactPhone: "5125550100",
    address: "100 River Road",
    city: "Austin",
    provinceRegion: "Texas",
    postalCode: "78701",
    password: "Password123!",
    acceptTerms: true,
  });
  assert.equal(missingName.success, false);

  const noTerms = schoolRegistrationSchema.safeParse({
    schoolName: "Riverside Academy",
    athleticDirectorName: "Pat Director",
    contactEmail: "director@riverside.edu",
    contactPhone: "5125550100",
    address: "100 River Road",
    city: "Austin",
    provinceRegion: "Texas",
    postalCode: "78701",
    password: "Password123!",
    acceptTerms: false,
  });
  assert.equal(noTerms.success, false);
});

test("school registration rejects duplicate institutional users and schools", async () => {
  const { registerSchool } = await import("../src/services/school.service.js");
  const input = {
    schoolName: "Riverside Academy",
    athleticDirectorName: "Pat Director",
    contactEmail: "director@riverside.edu",
    contactPhone: "5125550100",
    address: "100 River Road",
    city: "Austin",
    provinceRegion: "Texas",
    postalCode: "78701",
    password: "Password123!",
    plan: "ANNUAL_1500" as const,
    acceptTerms: true,
  };

  await withMocks(
    { user: { findUnique: async () => ({ id: "existing-user" }) } },
    async () => {
      await assert.rejects(
        () => registerSchool(input as never),
        (err) => statusOf(err) === 409
      );
    }
  );

  await withMocks(
    { user: { findUnique: async () => null }, school: { findFirst: async () => ({ id: "school-existing" }) } },
    async () => {
      await assert.rejects(
        () => registerSchool(input as never),
        (err) => statusOf(err) === 409
      );
    }
  );
});

test("school registration creates a pending school with admin membership and subscription", async () => {
  const { registerSchool } = await import("../src/services/school.service.js");

  const result = await withMocks(
    {
      user: { findUnique: async () => null, create: async (args: { data?: AnyRecord }) => ({ id: "user-new", ...args.data }) },
      school: {
        findFirst: async () => null,
        create: async (args: { data?: AnyRecord }) => ({ id: "school-new", ...args.data }),
      },
      schoolMembership: { create: async () => ({}) },
      subscription: { create: async () => ({}) },
      legalAcceptance: { createMany: async () => ({}) },
    },
    async () => registerSchool({
      schoolName: "  Riverside Academy  ",
      athleticDirectorName: "  Pat Director  ",
      contactEmail: "Director@Riverside.edu ",
      contactPhone: " 5125550100 ",
      address: " 100 River Road ",
      city: " Austin ",
      provinceRegion: " Texas ",
      postalCode: " 78701 ",
      password: "Password123!",
      plan: "ANNUAL_1500",
      acceptTerms: true,
      country: "United States",
    } as never)
  );

  assert.equal(result.school.status, "PENDING");
  assert.equal(result.school.schoolId, undefined);
  assert.equal(result.user.globalRole, "SCHOOL_STAFF");
  assert.equal(result.status, "PENDING");
  assert.equal(result.message.includes("pending review"), true);
});

test("school approval allocates a permanent School ID and is idempotent", async () => {
  const { approveSchool } = await import("../src/services/school.service.js");
  const { prisma } = await import("../src/config/prisma.js");
  const dbLocal = prisma as unknown as Record<string, Record<string, unknown>>;

  await withMocks(
    {
      school: {
        findUnique: async () => ({ id: "school-new", status: "PENDING", schoolId: null, name: "Riverside Academy" }),
        update: async (args: { data?: AnyRecord }) => ({ id: "school-new", ...args.data }),
      },
      subscription: { updateMany: async () => ({ count: 1 }) },
    },
    async () => {
      const approved = await approveSchool("school-new", "admin-1", dbLocal as never);
      assert.equal(approved.status, "APPROVED");
      assert.equal(typeof approved.schoolId, "string");
      assert.ok(String(approved.schoolId).startsWith("SCH-"));
      return approved;
    }
  );

  await withMocks(
    {
      school: {
        findUnique: async () => ({ id: "school-new", status: "APPROVED", schoolId: "SCH-10001", name: "Riverside Academy" }),
      },
    },
    async () => {
      const approved = await approveSchool("school-new", "admin-1", dbLocal as never);
      assert.equal(approved.status, "APPROVED");
      assert.equal(approved.schoolId, "SCH-10001");
    }
  );

  await withMocks(
    { school: { findUnique: async () => null } },
    async () => {
      await assert.rejects(
        () => approveSchool("missing", "admin-1", dbLocal as never),
        (err) => statusOf(err) === 404
      );
    }
  );
});

test("rejected and suspended schools follow the platform admin workflow", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const dbLocal = prisma as unknown as Record<string, Record<string, unknown>>;
  const { rejectSchool, suspendSchool } = await import("../src/services/school.service.js");

  await withMocks(
    { school: { findUnique: async () => ({ id: "school-new", status: "APPROVED" }) } },
    async () => {
      await assert.rejects(
        () => rejectSchool("school-new"),
        (err) => statusOf(err) === 400
      );
    }
  );

  await withMocks(
    { school: { findUnique: async () => ({ id: "school-new", status: "PENDING" }), update: async (args: { data?: AnyRecord }) => ({ id: "school-new", ...args.data }) } },
    async () => {
      const rejected = await rejectSchool("school-new");
      assert.equal(rejected.status, "REJECTED");
    }
  );

  await withMocks(
    { school: { findUnique: async () => null } },
    async () => {
      await assert.rejects(
        () => suspendSchool("missing"),
        (err) => statusOf(err) === 404
      );
    }
  );
});