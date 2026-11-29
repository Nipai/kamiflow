import { NextRequest } from "next/server";
import crypto from "crypto";

export interface CronOptions {
  maxResults?: number;
  bufferSeconds?: number;
  forceRefresh?: boolean;
}

export interface ClassifyCronOptions {
  limit?: number;
  enableLLM?: boolean;
  forceLLM?: boolean;
}

export interface ForwardCronOptions {
  limit?: number;
  forceGeneratedPdf?: boolean;
  dryRun?: boolean;
}

export interface MasterCronOptions {
  limit?: number;
  maxResults?: number;
  bufferSeconds?: number;
  forceRefresh?: boolean;
  classifyLimit?: number;
  enableLLM?: boolean;
  forceLLM?: boolean;
  forwardLimit?: number;
  forceGeneratedPdf?: boolean;
  dryRun?: boolean;
  skipSync?: boolean;
  skipClassify?: boolean;
  skipForward?: boolean;
  stopOnError?: boolean;
  steps?: {
    sync?: boolean;
    classify?: boolean;
    forward?: boolean;
  };
  syncOptions?: CronOptions;
  classifyOptions?: ClassifyCronOptions;
  forwardOptions?: ForwardCronOptions;
}

/**
 * Verifieert of het binnenkomende verzoek een geldig cron-geheim bevat.
 * Ondersteunt:
 * 1. Authorization: Bearer <CRON_SECRET>
 * 2. Header: x-cron-secret: <CRON_SECRET>
 * 3. Query parameter: ?secret=<CRON_SECRET> of ?key=<CRON_SECRET>
 *
 * Gebruikt een timing-safe vergelijking om timing attacks te voorkomen.
 */
export function verifyCronSecret(
  request: NextRequest | Request,
  expectedSecret?: string
): boolean {
  const secret = expectedSecret ?? process.env.CRON_SECRET;
  if (!secret || typeof secret !== "string" || secret.trim().length === 0) {
    return false;
  }

  const cleanExpected = secret.trim();
  let token: string | null = null;

  // 1. Authorization header (Bearer <token>)
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match) {
      token = match[1].trim();
    }
  }

  // 2. Custom header (x-cron-secret)
  if (!token) {
    const customHeader = request.headers.get("x-cron-secret");
    if (customHeader) {
      token = customHeader.trim();
    }
  }

  // 3. Query parameters (?secret= of ?key=)
  if (!token && request.url) {
    try {
      const url = new URL(request.url);
      const querySecret =
        url.searchParams.get("secret") || url.searchParams.get("key");
      if (querySecret) {
        token = querySecret.trim();
      }
    } catch {
      // Ongeldige URL op request
    }
  }

  if (!token) {
    return false;
  }

  const expectedBuffer = Buffer.from(cleanExpected, "utf-8");
  const tokenBuffer = Buffer.from(token, "utf-8");

  if (expectedBuffer.length !== tokenBuffer.length) {
    return false;
  }

  try {
    return crypto.timingSafeEqual(expectedBuffer, tokenBuffer);
  } catch {
    return false;
  }
}

/**
 * Extraheert synchronisatie-opties uit de query parameters en/of de JSON request body.
 */
export async function extractCronOptions(
  request: NextRequest | Request
): Promise<CronOptions> {
  const options: CronOptions = {};

  // 1. Query parameters
  if (request.url) {
    try {
      const url = new URL(request.url);
      const maxResultsParam = url.searchParams.get("maxResults");
      if (maxResultsParam) {
        const parsed = parseInt(maxResultsParam, 10);
        if (!Number.isNaN(parsed) && parsed > 0) {
          options.maxResults = parsed;
        }
      }

      const bufferParam = url.searchParams.get("bufferSeconds");
      if (bufferParam) {
        const parsed = parseInt(bufferParam, 10);
        if (!Number.isNaN(parsed) && parsed >= 0) {
          options.bufferSeconds = parsed;
        }
      }

      const forceRefreshParam = url.searchParams.get("forceRefresh");
      if (forceRefreshParam !== null) {
        options.forceRefresh =
          forceRefreshParam === "true" ||
          forceRefreshParam === "1" ||
          forceRefreshParam === "";
      }
    } catch {
      // Negeer URL parsing fout
    }
  }

  // 2. JSON Body (voor POST verzoeken)
  if (request.method === "POST") {
    try {
      const contentType = request.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const reqToRead =
          typeof (request as Request).clone === "function"
            ? (request as Request).clone()
            : request;
        const body = await reqToRead.json();

        if (body && typeof body === "object") {
          if (
            typeof body.maxResults === "number" &&
            !Number.isNaN(body.maxResults) &&
            body.maxResults > 0
          ) {
            options.maxResults = body.maxResults;
          }
          if (
            typeof body.bufferSeconds === "number" &&
            !Number.isNaN(body.bufferSeconds) &&
            body.bufferSeconds >= 0
          ) {
            options.bufferSeconds = body.bufferSeconds;
          }
          if (typeof body.forceRefresh === "boolean") {
            options.forceRefresh = body.forceRefresh;
          }
        }
      }
    } catch {
      // Body leeg of geen geldige JSON; negeer en behoud query opties
    }
  }

  return options;
}

/**
 * Extraheert classificatie-opties uit de query parameters en/of de JSON request body.
 */
export async function extractClassifyCronOptions(
  request: NextRequest | Request
): Promise<ClassifyCronOptions> {
  const options: ClassifyCronOptions = {};

  // 1. Query parameters
  if (request.url) {
    try {
      const url = new URL(request.url);
      const limitParam = url.searchParams.get("limit");
      if (limitParam) {
        const parsed = parseInt(limitParam, 10);
        if (!Number.isNaN(parsed) && parsed > 0) {
          options.limit = parsed;
        }
      }

      const enableLLMParam = url.searchParams.get("enableLLM");
      if (enableLLMParam !== null) {
        options.enableLLM = enableLLMParam !== "false" && enableLLMParam !== "0";
      }

      const forceLLMParam = url.searchParams.get("forceLLM");
      if (forceLLMParam !== null) {
        options.forceLLM =
          forceLLMParam === "true" ||
          forceLLMParam === "1" ||
          forceLLMParam === "";
      }
    } catch {
      // Negeer URL parsing fout
    }
  }

  // 2. JSON Body (voor POST verzoeken)
  if (request.method === "POST") {
    try {
      const contentType = request.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const reqToRead =
          typeof (request as Request).clone === "function"
            ? (request as Request).clone()
            : request;
        const body = await reqToRead.json();

        if (body && typeof body === "object") {
          if (
            typeof body.limit === "number" &&
            !Number.isNaN(body.limit) &&
            body.limit > 0
          ) {
            options.limit = body.limit;
          }
          if (typeof body.enableLLM === "boolean") {
            options.enableLLM = body.enableLLM;
          }
          if (typeof body.forceLLM === "boolean") {
            options.forceLLM = body.forceLLM;
          }
        }
      }
    } catch {
      // Body leeg of ongeldig
    }
  }

  return options;
}

/**
 * Extraheert factuur-doorstuur opties uit de query parameters en/of de JSON request body.
 */
export async function extractForwardCronOptions(
  request: NextRequest | Request
): Promise<ForwardCronOptions> {
  const options: ForwardCronOptions = {};

  // 1. Query parameters
  if (request.url) {
    try {
      const url = new URL(request.url);
      const limitParam = url.searchParams.get("limit");
      if (limitParam) {
        const parsed = parseInt(limitParam, 10);
        if (!Number.isNaN(parsed) && parsed > 0) {
          options.limit = parsed;
        }
      }

      const forceGenParam = url.searchParams.get("forceGeneratedPdf");
      if (forceGenParam !== null) {
        options.forceGeneratedPdf =
          forceGenParam === "true" ||
          forceGenParam === "1" ||
          forceGenParam === "";
      }

      const dryRunParam = url.searchParams.get("dryRun");
      if (dryRunParam !== null) {
        options.dryRun =
          dryRunParam === "true" ||
          dryRunParam === "1" ||
          dryRunParam === "";
      }
    } catch {
      // Negeer URL parsing fout
    }
  }

  // 2. JSON Body (voor POST verzoeken)
  if (request.method === "POST") {
    try {
      const contentType = request.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const reqToRead =
          typeof (request as Request).clone === "function"
            ? (request as Request).clone()
            : request;
        const body = await reqToRead.json();

        if (body && typeof body === "object") {
          if (
            typeof body.limit === "number" &&
            !Number.isNaN(body.limit) &&
            body.limit > 0
          ) {
            options.limit = body.limit;
          }
          if (typeof body.forceGeneratedPdf === "boolean") {
            options.forceGeneratedPdf = body.forceGeneratedPdf;
          }
          if (typeof body.dryRun === "boolean") {
            options.dryRun = body.dryRun;
          }
        }
      }
    } catch {
      // Body leeg of ongeldig
    }
  }

  return options;
}

/**
 * Extraheert master pipeline opties uit query parameters en/of de JSON request body.
 */
export async function extractMasterCronOptions(
  request: NextRequest | Request
): Promise<MasterCronOptions> {
  const options: MasterCronOptions = {};

  // 1. Query parameters
  if (request.url) {
    try {
      const url = new URL(request.url);

      const limitParam = url.searchParams.get("limit");
      if (limitParam) {
        const parsed = parseInt(limitParam, 10);
        if (!Number.isNaN(parsed) && parsed > 0) {
          options.limit = parsed;
        }
      }

      const maxResultsParam = url.searchParams.get("maxResults");
      if (maxResultsParam) {
        const parsed = parseInt(maxResultsParam, 10);
        if (!Number.isNaN(parsed) && parsed > 0) {
          options.maxResults = parsed;
        }
      }

      const bufferParam = url.searchParams.get("bufferSeconds");
      if (bufferParam) {
        const parsed = parseInt(bufferParam, 10);
        if (!Number.isNaN(parsed) && parsed >= 0) {
          options.bufferSeconds = parsed;
        }
      }

      const forceRefreshParam = url.searchParams.get("forceRefresh");
      if (forceRefreshParam !== null) {
        options.forceRefresh =
          forceRefreshParam === "true" ||
          forceRefreshParam === "1" ||
          forceRefreshParam === "";
      }

      const classifyLimitParam = url.searchParams.get("classifyLimit");
      if (classifyLimitParam) {
        const parsed = parseInt(classifyLimitParam, 10);
        if (!Number.isNaN(parsed) && parsed > 0) {
          options.classifyLimit = parsed;
        }
      }

      const enableLLMParam = url.searchParams.get("enableLLM");
      if (enableLLMParam !== null) {
        options.enableLLM = enableLLMParam !== "false" && enableLLMParam !== "0";
      }

      const forceLLMParam = url.searchParams.get("forceLLM");
      if (forceLLMParam !== null) {
        options.forceLLM =
          forceLLMParam === "true" ||
          forceLLMParam === "1" ||
          forceLLMParam === "";
      }

      const forwardLimitParam = url.searchParams.get("forwardLimit");
      if (forwardLimitParam) {
        const parsed = parseInt(forwardLimitParam, 10);
        if (!Number.isNaN(parsed) && parsed > 0) {
          options.forwardLimit = parsed;
        }
      }

      const forceGenParam = url.searchParams.get("forceGeneratedPdf");
      if (forceGenParam !== null) {
        options.forceGeneratedPdf =
          forceGenParam === "true" ||
          forceGenParam === "1" ||
          forceGenParam === "";
      }

      const dryRunParam = url.searchParams.get("dryRun");
      if (dryRunParam !== null) {
        options.dryRun =
          dryRunParam === "true" ||
          dryRunParam === "1" ||
          dryRunParam === "";
      }

      const skipSyncParam = url.searchParams.get("skipSync");
      if (skipSyncParam !== null) {
        options.skipSync =
          skipSyncParam === "true" ||
          skipSyncParam === "1" ||
          skipSyncParam === "";
      }

      const skipClassifyParam = url.searchParams.get("skipClassify");
      if (skipClassifyParam !== null) {
        options.skipClassify =
          skipClassifyParam === "true" ||
          skipClassifyParam === "1" ||
          skipClassifyParam === "";
      }

      const skipForwardParam = url.searchParams.get("skipForward");
      if (skipForwardParam !== null) {
        options.skipForward =
          skipForwardParam === "true" ||
          skipForwardParam === "1" ||
          skipForwardParam === "";
      }

      const stopOnErrorParam = url.searchParams.get("stopOnError");
      if (stopOnErrorParam !== null) {
        options.stopOnError =
          stopOnErrorParam === "true" ||
          stopOnErrorParam === "1" ||
          stopOnErrorParam === "";
      }
    } catch {
      // Negeer URL parsing fout
    }
  }

  // 2. JSON Body (voor POST verzoeken)
  if (request.method === "POST") {
    try {
      const contentType = request.headers.get("content-type") || "";
      if (contentType.includes("application/json")) {
        const reqToRead =
          typeof (request as Request).clone === "function"
            ? (request as Request).clone()
            : request;
        const body = await reqToRead.json();

        if (body && typeof body === "object") {
          if (
            typeof body.limit === "number" &&
            !Number.isNaN(body.limit) &&
            body.limit > 0
          ) {
            options.limit = body.limit;
          }
          if (
            typeof body.maxResults === "number" &&
            !Number.isNaN(body.maxResults) &&
            body.maxResults > 0
          ) {
            options.maxResults = body.maxResults;
          }
          if (
            typeof body.bufferSeconds === "number" &&
            !Number.isNaN(body.bufferSeconds) &&
            body.bufferSeconds >= 0
          ) {
            options.bufferSeconds = body.bufferSeconds;
          }
          if (typeof body.forceRefresh === "boolean") {
            options.forceRefresh = body.forceRefresh;
          }
          if (
            typeof body.classifyLimit === "number" &&
            !Number.isNaN(body.classifyLimit) &&
            body.classifyLimit > 0
          ) {
            options.classifyLimit = body.classifyLimit;
          }
          if (typeof body.enableLLM === "boolean") {
            options.enableLLM = body.enableLLM;
          }
          if (typeof body.forceLLM === "boolean") {
            options.forceLLM = body.forceLLM;
          }
          if (
            typeof body.forwardLimit === "number" &&
            !Number.isNaN(body.forwardLimit) &&
            body.forwardLimit > 0
          ) {
            options.forwardLimit = body.forwardLimit;
          }
          if (typeof body.forceGeneratedPdf === "boolean") {
            options.forceGeneratedPdf = body.forceGeneratedPdf;
          }
          if (typeof body.dryRun === "boolean") {
            options.dryRun = body.dryRun;
          }
          if (typeof body.skipSync === "boolean") {
            options.skipSync = body.skipSync;
          }
          if (typeof body.skipClassify === "boolean") {
            options.skipClassify = body.skipClassify;
          }
          if (typeof body.skipForward === "boolean") {
            options.skipForward = body.skipForward;
          }
          if (typeof body.stopOnError === "boolean") {
            options.stopOnError = body.stopOnError;
          }

          if (body.steps && typeof body.steps === "object") {
            options.steps = {};
            if (typeof body.steps.sync === "boolean") {
              options.steps.sync = body.steps.sync;
              if (body.steps.sync === false) options.skipSync = true;
            }
            if (typeof body.steps.classify === "boolean") {
              options.steps.classify = body.steps.classify;
              if (body.steps.classify === false) options.skipClassify = true;
            }
            if (typeof body.steps.forward === "boolean") {
              options.steps.forward = body.steps.forward;
              if (body.steps.forward === false) options.skipForward = true;
            }
          }

          if (body.syncOptions && typeof body.syncOptions === "object") {
            options.syncOptions = body.syncOptions;
          }
          if (body.classifyOptions && typeof body.classifyOptions === "object") {
            options.classifyOptions = body.classifyOptions;
          }
          if (body.forwardOptions && typeof body.forwardOptions === "object") {
            options.forwardOptions = body.forwardOptions;
          }
        }
      }
    } catch {
      // Body leeg of ongeldig
    }
  }

  return options;
}
