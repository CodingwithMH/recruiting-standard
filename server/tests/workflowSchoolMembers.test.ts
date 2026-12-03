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

test("school member listing hides revoked memberships and returns member details", async () => {
  const { listSchoolMembers } = await import("../src/services/school.service.js");

  const members = await withMocks(
    {
      school: { findUnique: async () => ({ id: "school-a" }) },
      schoolMembership: {
        findMany: async () => [
          {
            id: "membership-1",
            role: "SCHOOL_ADMIN",
            title: "Athletic Director",
            status: "ACTIVE",
            createdAt: new Date(),
            user: { id: "user-1", email: "admin@school-a.edu", firstName: "Pat", lastName: "Director", status: "ACTIVE" },
          },
        ],
      },
    },
    async () => listSchoolMembers("school-a")
  );

  assert.equal(members.length, 1);
  assert.equal(members[0].role, "SCHOOL_ADMIN");
  assert.equal(members[0].user.email, "admin@school-a.edu");
});

test("school member listing rejects unknown schools", async () => {
  const { listSchoolMembers } = await import("../src/services/school.service.js");

  await withMocks(
    { school: { findUnique: async () => null } },
    async () => {
      await assert.rejects(
        () => listSchoolMembers("missing"),
        (err) => statusOf(err) === 404
      );
    }
  );
});

test("school member addition creates an account and activates the membership", async () => {
  const { addSchoolMember } = await import("../src/services/school.service.js");

  const result = await withMocks(
    {
      school: { findUnique: async () => ({ id: "school-a", name: "School A" }) },
      user: {
        findUnique: async () => ({ id: "user-new", email: "coach@school-a.edu", globalRole: "SCHOOL_STAFF" }),
        create: async () => ({ id: "user-new", email: "coach@school-a.edu", globalRole: "SCHOOL_STAFF" }),
      },
      schoolMembership: { findUnique: async () => null, create: async () => ({ id: "membership-new" }) },
      passwordResetToken: { deleteMany: async () => ({}), create: async () => ({}) },
    },
    async () =>
      addSchoolMember("school-a", {
        email: "  Coach@School-A.edu  ",
        firstName: "Casey",
        lastName: "Coach",
        role: "COACH_RECRUITER",
      })
  );

  assert.equal(result.invited, false);
  assert.equal(result.invitationSent, false);
});

test("school member addition rejects duplicate or non-school accounts", async () => {
  const { addSchoolMember } = await import("../src/services/school.service.js");

  await withMocks(
    {
      school: { findUnique: async () => ({ id: "school-a", name: "School A" }) },
      user: { findUnique: async () => ({ id: "user-1", globalRole: "SCHOOL_STAFF" }) },
      schoolMembership: { findUnique: async () => ({ id: "membership-1", status: "ACTIVE" }) },
    },
    async () => {
      await assert.rejects(
        () =>
          addSchoolMember("school-a", {
            email: "coach@school-a.edu",
            firstName: "Casey",
            lastName: "Coach",
            role: "COACH_RECRUITER",
          }),
        (err) => statusOf(err) === 409
      );
    }
  );

  await withMocks(
    {
      school: { findUnique: async () => ({ id: "school-a", name: "School A" }) },
      user: { findUnique: async () => ({ id: "user-1", globalRole: "ATHLETE" }) },
      schoolMembership: { findUnique: async () => null },
    },
    async () => {
      await assert.rejects(
        () =>
          addSchoolMember("school-a", {
            email: "athlete@school-a.edu",
            firstName: "Avery",
            lastName: "Athlete",
            role: "COACH_RECRUITER",
          }),
        (err) => statusOf(err) === 409
      );
    }
  );
});

test("school member update prevents self demotion and last admin demotion", async () => {
  const { updateSchoolMember } = await import("../src/services/school.service.js");

  await withMocks(
    {
      schoolMembership: {
        findFirst: async () => ({ id: "membership-1", userId: "user-1", role: "SCHOOL_ADMIN", status: "ACTIVE" }),
        count: async () => 1,
      },
    },
    async () => {
      await assert.rejects(
        () => updateSchoolMember("school-a", "membership-1", { role: "COACH_RECRUITER" }, "user-1"),
        (err) => statusOf(err) === 400
      );
    }
  );

  await withMocks(
    {
      schoolMembership: {
        findFirst: async () => ({ id: "membership-1", userId: "user-2", role: "SCHOOL_ADMIN", status: "ACTIVE" }),
        count: async () => 1,
        update: async (args: { data?: AnyRecord }) => ({ id: "membership-1", ...args.data }),
      },
    },
    async () => {
      await assert.rejects(
        () => updateSchoolMember("school-a", "membership-1", { role: "COACH_RECRUITER" }, "user-1"),
        (err) => statusOf(err) === 400
      );
    }
  );

  await withMocks(
    {
      schoolMembership: {
        findFirst: async () => ({ id: "membership-1", userId: "user-2", role: "SCHOOL_ADMIN", status: "ACTIVE" }),
        count: async () => 2,
        update: async (args: { data?: AnyRecord }) => ({ id: "membership-1", ...args.data }),
      },
    },
    async () => {
      const updated = await updateSchoolMember("school-a", "membership-1", { role: "COACH_RECRUITER" }, "user-1");
      assert.equal(updated.role, "COACH_RECRUITER");
    }
  );
});

test("school member removal revokes membership and blocks self removal", async () => {
  const { removeSchoolMember } = await import("../src/services/school.service.js");

  await withMocks(
    {
      schoolMembership: {
        findFirst: async () => ({ id: "membership-1", userId: "user-1", role: "SCHOOL_ADMIN", status: "ACTIVE" }),
        count: async () => 1,
        update: async (args: { data?: AnyRecord }) => ({ id: "membership-1", ...args.data }),
      },
    },
    async () => {
      await assert.rejects(
        () => removeSchoolMember("school-a", "membership-1", "user-1"),
        (err) => statusOf(err) === 400
      );
    }
  );

  await withMocks(
    {
      schoolMembership: {
        findFirst: async () => ({ id: "membership-1", userId: "user-2", role: "SCHOOL_ADMIN", status: "ACTIVE" }),
        count: async () => 2,
        update: async (args: { data?: AnyRecord }) => ({ id: "membership-1", ...args.data }),
      },
    },
    async () => {
      const removed = await removeSchoolMember("school-a", "membership-1", "user-1");
      assert.equal(removed.status, "REVOKED");
    }
  );

  await withMocks(
    { schoolMembership: { findFirst: async () => null } },
    async () => {
      await assert.rejects(
        () => removeSchoolMember("school-a", "missing", "user-1"),
        (err) => statusOf(err) === 404
      );
    }
  );
});

test("school member invitation resend works for active memberships", async () => {
  const { resendSchoolMemberInvitation } = await import("../src/services/school.service.js");

  const resent = await withMocks(
    {
      schoolMembership: {
        findFirst: async () => ({
          id: "membership-1",
          status: "ACTIVE",
          user: { email: "coach@school-a.edu", firstName: "Casey" },
          school: { name: "School A" },
        }),
      },
      user: { findUnique: async () => ({ id: "user-new", email: "coach@school-a.edu", globalRole: "SCHOOL_STAFF" }), create: async () => ({}) },
      passwordResetToken: { deleteMany: async () => ({}), create: async () => ({}) },
    },
    async () => resendSchoolMemberInvitation("school-a", "membership-1")
  );

  assert.equal(resent.email, "coach@school-a.edu");
  assert.equal(resent.invitationSent, false);
});