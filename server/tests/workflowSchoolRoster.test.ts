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

test("school roster lists affiliated student athletes", async () => {
  const { listSchoolAthletes } = await import("../src/services/school.service.js");

  const athletes = await withMocks(
    {
      school: { findUnique: async () => ({ id: "school-a", schoolId: "SCH-10001", name: "School A" }) },
      user: { findMany: async () => [{ id: "athlete-1", email: "athlete@school-a.edu", globalRole: "ATHLETE", status: "PENDING" }] },
    },
    async () => listSchoolAthletes("school-a")
  );

  assert.equal(athletes.length, 1);
  assert.equal(athletes[0].globalRole, "ATHLETE");
});

test("school roster rejects unknown schools", async () => {
  const { listSchoolAthletes } = await import("../src/services/school.service.js");

  await withMocks(
    { school: { findUnique: async () => null } },
    async () => {
      await assert.rejects(
        () => listSchoolAthletes("missing"),
        (err) => statusOf(err) === 404
      );
    }
  );
});

test("school athlete approval activates an affiliated athlete", async () => {
  const { approveSchoolAthlete } = await import("../src/services/school.service.js");
  const { prisma } = await import("../src/config/prisma.js");
  const dbLocal = prisma as unknown as Record<string, Record<string, unknown>>;

  let updateData: AnyRecord | undefined;

  const approved = await withMocks(
    {
      school: { findUnique: async () => ({ id: "school-a", schoolId: "SCH-10001", name: "School A" }) },
      user: { findUnique: async () => ({ id: "athlete-1", email: "athlete@school-a.edu", globalRole: "ATHLETE", schoolId: "SCH-10001", status: "PENDING" }), update: async (args: { data?: AnyRecord }) => { updateData = args.data; return { id: "athlete-1", ...args.data }; } },
    },
    async () => approveSchoolAthlete("school-a", "athlete-1")
  );

  assert.equal(approved.status, "ACTIVE");
  assert.equal(updateData?.status, "ACTIVE");
});

test("school athlete approval rejects unknown, non-athlete, or unaffiliated athletes", async () => {
  const { approveSchoolAthlete } = await import("../src/services/school.service.js");
  const { prisma } = await import("../src/config/prisma.js");
  const dbLocal = prisma as unknown as Record<string, Record<string, unknown>>;

  await withMocks(
    { school: { findUnique: async () => null } },
    async () => {
      await assert.rejects(
        () => approveSchoolAthlete("missing", "athlete-1"),
        (err) => statusOf(err) === 404
      );
    }
  );

  await withMocks(
    {
      school: { findUnique: async () => ({ id: "school-a", schoolId: "SCH-10001", name: "School A" }) },
      user: { findUnique: async () => ({ id: "user-1", email: "coach@school-a.edu", globalRole: "SCHOOL_STAFF", schoolId: "SCH-10001", status: "ACTIVE" }) },
    },
    async () => {
      await assert.rejects(
        () => approveSchoolAthlete("school-a", "user-1"),
        (err) => statusOf(err) === 404
      );
    }
  );

  await withMocks(
    {
      school: { findUnique: async () => ({ id: "school-a", schoolId: "SCH-10001", name: "School A" }) },
      user: { findUnique: async () => ({ id: "athlete-1", email: "athlete@school-a.edu", globalRole: "ATHLETE", schoolId: "SCH-99999", status: "PENDING" }) },
    },
    async () => {
      await assert.rejects(
        () => approveSchoolAthlete("school-a", "athlete-1"),
        (err) => statusOf(err) === 403
      );
    }
  );
});

test("school athlete rejection deactivates an affiliated athlete", async () => {
  const { rejectSchoolAthlete } = await import("../src/services/school.service.js");
  const { prisma } = await import("../src/config/prisma.js");
  const dbLocal = prisma as unknown as Record<string, Record<string, unknown>>;

  let updateData: AnyRecord | undefined;

  const rejected = await withMocks(
    {
      school: { findUnique: async () => ({ id: "school-a", schoolId: "SCH-10001", name: "School A" }) },
      user: { findUnique: async () => ({ id: "athlete-1", email: "athlete@school-a.edu", globalRole: "ATHLETE", schoolId: "SCH-10001", status: "ACTIVE" }), update: async (args: { data?: AnyRecord }) => { updateData = args.data; return { id: "athlete-1", ...args.data }; } },
    },
    async () => rejectSchoolAthlete("school-a", "athlete-1")
  );

  assert.equal(rejected.status, "INACTIVE");
  assert.equal(updateData?.status, "INACTIVE");
});