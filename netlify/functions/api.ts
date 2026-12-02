import serverless from "serverless-http";
import { connectLambda } from "@netlify/blobs";
import { createApiApp } from "../../src/server/app.ts";
import { syncBlobsToDisk, flushDiskChangesToBlobs } from "../../src/server/storage/dataDir.ts";
import { flushExamsToDiskSync } from "../../src/server/exams/store.ts";
import { flushPaymentsToDiskSync } from "../../src/server/payments/store.ts";

const app = createApiApp();
const serverlessHandler = serverless(app, {
  binary: [
    "image/*",
    "application/pdf",
    "application/octet-stream",
    "video/*",
  ],
});

export const handler = async (event: any, context: any) => {
  try {
    connectLambda(event);
  } catch {
    // connectLambda only needed when Netlify Blobs context header/event payload is attached
  }

  await syncBlobsToDisk();

  const method = String(event?.httpMethod || event?.requestContext?.http?.method || "GET").toUpperCase();
  const response = await serverlessHandler(event, context);

  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
    flushExamsToDiskSync();
    flushPaymentsToDiskSync();
    await flushDiskChangesToBlobs();
  }

  return response;
};
