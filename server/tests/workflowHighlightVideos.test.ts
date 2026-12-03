import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.NODE_ENV = "test";
process.env.DATABASE_URL =
  "postgresql://postgres:postgres@localhost:5432/recruiting_standard_test?schema=public";
process.env.JWT_SECRET = "test-only-secret-value-not-used-in-production-min-32-chars";
process.env.CLOUDINARY_CLOUD_NAME = "test-cloud";
process.env.CLOUDINARY_API_KEY = "test-key";
process.env.CLOUDINARY_API_SECRET = "test-secret";
process.env.CLOUDINARY_UPLOAD_FOLDER = "recruiting-standard/highlights";

import { Prisma } from "@prisma/client";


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

test("highlight validation requires HTTPS and a bounded metadata payload", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { env } = await import("../src/config/env.js");
  const { MAX_HIGHLIGHTS_PER_ATHLETE, createVideoUploadCredentials, deleteHighlight, listHighlights, saveHighlight, saveHighlightSchema } = await import("../src/services/highlight.service.js");
  const db = prisma as unknown as Record<string, Record<string, unknown>>;
  assert.equal(
    saveHighlightSchema.safeParse({ videoUrl: "http://youtube.com/watch?v=1" })
      .success,
    false
  );
  assert.equal(
    saveHighlightSchema.safeParse({ videoUrl: "not-a-url" }).success,
    false
  );
  assert.equal(
    saveHighlightSchema.safeParse({
      videoUrl: "https://youtube.com/watch?v=1",
      durationSeconds: 10,
      sizeBytes: 1024,
    }).success,
    true
  );
});

test("video upload credentials are signed with the server secret", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { env } = await import("../src/config/env.js");
  const { MAX_HIGHLIGHTS_PER_ATHLETE, createVideoUploadCredentials, deleteHighlight, listHighlights, saveHighlight, saveHighlightSchema } = await import("../src/services/highlight.service.js");
  const credentials = await createVideoUploadCredentials("athlete-1");

  assert.equal(credentials.provider, "CLOUDINARY");
  assert.equal(credentials.cloudName, "test-cloud");
  assert.equal(credentials.apiKey, "test-key");
  assert.equal(credentials.folder, "recruiting-standard/highlights/athletes/athlete-1");
  assert.equal(
    credentials.uploadUrl,
    "https://api.cloudinary.com/v1_1/test-cloud/video/upload"
  );
  assert.equal(credentials.maxBytes, env.CLOUDINARY_MAX_VIDEO_BYTES);
  assert.deepEqual(credentials.allowedFormats, ["mp4", "mov", "webm", "m4v"]);

  const toSign = `folder=${credentials.folder}&timestamp=${credentials.timestamp}`;
  const expected = crypto
    .createHash("sha1")
    .update(`${toSign}test-secret`)
    .digest("hex");
  assert.equal(credentials.signature, expected);
  assert.match(credentials.signature, /^[a-f0-9]{40}$/);
});

test("video upload credentials return 503 when Cloudinary is not configured", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { env } = await import("../src/config/env.js");
  const { MAX_HIGHLIGHTS_PER_ATHLETE, createVideoUploadCredentials, deleteHighlight, listHighlights, saveHighlight, saveHighlightSchema } = await import("../src/services/highlight.service.js");
  const original = env.CLOUDINARY_CLOUD_NAME;
  env.CLOUDINARY_CLOUD_NAME = undefined;

  try {
    await assert.rejects(
      () => createVideoUploadCredentials("athlete-1"),
      (err) => statusOf(err) === 503
    );
  } finally {
    env.CLOUDINARY_CLOUD_NAME = original;
  }
});

test("highlights accept supported providers and reject unsupported hosts", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { env } = await import("../src/config/env.js");
  const { MAX_HIGHLIGHTS_PER_ATHLETE, createVideoUploadCredentials, deleteHighlight, listHighlights, saveHighlight, saveHighlightSchema } = await import("../src/services/highlight.service.js");
  const cases: Array<[string, string]> = [
    ["https://www.youtube.com/watch?v=abc", "YOUTUBE"],
    ["https://youtu.be/abc", "YOUTUBE"],
    ["https://www.hudl.com/video/1", "HUDL"],
    ["https://vimeo.com/123", "VIMEO"],
    [
      "https://res.cloudinary.com/test-cloud/video/upload/v1/recruiting-standard/highlights/athletes/athlete-1/highlight.mp4",
      "CLOUDINARY",
    ],
  ];

  for (const [videoUrl, provider] of cases) {
    let createData: AnyRecord | undefined;

    await withMocks(
      {
        highlightVideo: {
          count: async () => 0,
          create: async (args: { data?: AnyRecord }) => {
            createData = args.data;
            return { id: "hl-1", ...args.data };
          },
        },
      },
      async () => {
        const result = await saveHighlight("athlete-1", { videoUrl });
        assert.equal(createData?.provider, provider);
        assert.equal(result.id, "hl-1");
      }
    );
  }

  await withMocks(
    { highlightVideo: { count: async () => 0 } },
    async () => {
      await assert.rejects(
        () => saveHighlight("athlete-1", { videoUrl: "https://example.com/video.mp4" }),
        (err) => statusOf(err) === 400
      );
    }
  );

  await withMocks(
    { highlightVideo: { count: async () => 0 } },
    async () => {
      await assert.rejects(
        () =>
          saveHighlight("athlete-1", {
            videoUrl: "https://res.cloudinary.com/other-cloud/video/upload/v1/x.mp4",
          }),
        (err) => statusOf(err) === 400
      );
    }
  );

  await withMocks(
    { highlightVideo: { count: async () => 0 } },
    async () => {
      await assert.rejects(
        () =>
          saveHighlight("athlete-1", {
            videoUrl:
              "https://res.cloudinary.com/test-cloud/video/upload/v1/recruiting-standard/highlights/athletes/athlete-2/other.mp4",
          }),
        (err) => statusOf(err) === 400
      );
    }
  );

  await withMocks(
    { highlightVideo: { count: async () => 0 } },
    async () => {
      await assert.rejects(
        () =>
          saveHighlight("athlete-1", {
            videoUrl:
              "https://res.cloudinary.com/test-cloud/video/upload/v1/recruiting-standard/highlights/athletes/athlete-1/highlight.mp4",
            publicId:
              "recruiting-standard/highlights/athletes/athlete-2/other",
          }),
        (err) => statusOf(err) === 400
      );
    }
  );
});

test("highlights enforce the per-athlete limit and duplicate protection", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { env } = await import("../src/config/env.js");
  const { MAX_HIGHLIGHTS_PER_ATHLETE, createVideoUploadCredentials, deleteHighlight, listHighlights, saveHighlight, saveHighlightSchema } = await import("../src/services/highlight.service.js");
  await withMocks(
    { highlightVideo: { count: async () => MAX_HIGHLIGHTS_PER_ATHLETE } },
    async () => {
      await assert.rejects(
        () =>
          saveHighlight("athlete-1", {
            videoUrl: "https://youtube.com/watch?v=abc",
          }),
        (err) => statusOf(err) === 400
      );
    }
  );

  await withMocks(
    {
      highlightVideo: {
        count: async () => 0,
        create: async () => {
          throw new Prisma.PrismaClientKnownRequestError("duplicate", {
            code: "P2002",
            clientVersion: "5.22.0",
          });
        },
      },
    },
    async () => {
      await assert.rejects(
        () =>
          saveHighlight("athlete-1", {
            videoUrl: "https://youtube.com/watch?v=abc",
          }),
        (err) => statusOf(err) === 409
      );
    }
  );
});

test("highlights can be listed and deleted with provider cleanup", async () => {
  const { prisma } = await import("../src/config/prisma.js");
  const { env } = await import("../src/config/env.js");
  const { MAX_HIGHLIGHTS_PER_ATHLETE, createVideoUploadCredentials, deleteHighlight, listHighlights, saveHighlight, saveHighlightSchema } = await import("../src/services/highlight.service.js");
  let listArgs: AnyRecord | undefined;

  await withMocks(
    {
      highlightVideo: {
        findMany: async (args: AnyRecord) => {
          listArgs = args;
          return [{ id: "hl-1" }];
        },
      },
    },
    async () => {
      const highlights = await listHighlights("athlete-1");
      assert.equal(highlights.length, 1);
      assert.equal((listArgs?.where as AnyRecord)?.userId, "athlete-1");
    }
  );

  let deletedId: string | undefined;

  await withMocks(
    {
      highlightVideo: {
        findFirst: async () => ({
          id: "hl-hudl",
          provider: "HUDL",
          publicId: null,
        }),
        delete: async (args: { where: { id: string } }) => {
          deletedId = args.where.id;
          return {};
        },
      },
    },
    async () => {
      await deleteHighlight("athlete-1", "hl-hudl");
      assert.equal(deletedId, "hl-hudl");
    }
  );

  const originalFetch = globalThis.fetch;
  let fetchCall: { url: string; init?: RequestInit } | undefined;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    fetchCall = { url, init };
    return { ok: true, status: 200 } as Response;
  }) as typeof fetch;

  try {
    await withMocks(
      {
        highlightVideo: {
          findFirst: async () => ({
            id: "hl-cloud",
            provider: "CLOUDINARY",
            publicId:
              "recruiting-standard/highlights/athletes/athlete-1/highlight",
          }),
          delete: async () => ({}),
        },
      },
      async () => {
        await deleteHighlight("athlete-1", "hl-cloud");
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  assert.ok(fetchCall?.url.includes("public_ids"));
  assert.equal(fetchCall?.init?.method, "DELETE");

  const originalFetchForOther = globalThis.fetch;
  let crossFolderFetch: { url: string } | undefined;
  globalThis.fetch = (async (url: string) => {
    crossFolderFetch = { url };
    return { ok: true, status: 200 } as Response;
  }) as typeof fetch;

  try {
    await withMocks(
      {
        highlightVideo: {
          findFirst: async () => ({
            id: "hl-cloud-other",
            provider: "CLOUDINARY",
            publicId:
              "recruiting-standard/highlights/athletes/athlete-2/highlight",
          }),
          delete: async () => ({}),
        },
      },
      async () => {
        await deleteHighlight("athlete-1", "hl-cloud-other");
      }
    );
  } finally {
    globalThis.fetch = originalFetchForOther;
  }

  assert.equal(crossFolderFetch, undefined);

  await withMocks(
    { highlightVideo: { findFirst: async () => null } },
    async () => {
      await assert.rejects(
        () => deleteHighlight("athlete-1", "missing"),
        (err) => statusOf(err) === 404
      );
    }
  );
});
