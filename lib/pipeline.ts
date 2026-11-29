import { SupabaseClient } from "@supabase/supabase-js";
import { Database } from "@/lib/database.types";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  syncAllActiveMailboxes,
  SyncAllMailboxesSummary,
  SyncAllMailboxesOptions,
} from "@/lib/mail";
import {
  classifyUnclassifiedEmails,
  BatchClassificationSummary,
  BatchClassifyOptions,
} from "@/lib/classification";
import {
  forwardPendingInvoices,
  BatchForwardSummary,
  BatchForwardOptions,
} from "@/lib/forwarding";

export interface MasterPipelineStepControl {
  sync?: boolean;
  classify?: boolean;
  forward?: boolean;
}

export interface MasterPipelineOptions {
  supabase?: SupabaseClient<Database>;
  fetchFn?: typeof fetch;
  stopOnError?: boolean;
  steps?: MasterPipelineStepControl;
  syncOptions?: Omit<SyncAllMailboxesOptions, "supabase" | "fetchFn">;
  classifyOptions?: Omit<BatchClassifyOptions, "supabaseClient">;
  forwardOptions?: Omit<BatchForwardOptions, "supabase" | "fetchFn">;
}

export interface StepResult<T> {
  executed: boolean;
  success: boolean;
  durationMs: number;
  summary?: T;
  error?: string;
}

export interface MasterPipelineTotals {
  mailboxesSynced: number;
  mailboxesFailed: number;
  newEmails: number;
  classified: number;
  invoicesFound: number;
  notInvoicesFound: number;
  unsureFound: number;
  classifyFailed: number;
  forwarded: number;
  forwardFailed: number;
  forwardSkipped: number;
  errorsCount: number;
}

export interface MasterPipelineSummary {
  timestamp: string;
  durationMs: number;
  success: boolean;
  stoppedEarly: boolean;
  steps: {
    sync: StepResult<SyncAllMailboxesSummary>;
    classify: StepResult<BatchClassificationSummary>;
    forward: StepResult<BatchForwardSummary>;
  };
  totals: MasterPipelineTotals;
  errors: string[];
}

/**
 * Voert de volledige end-to-end sync pipeline uit:
 * 1. Synchroniseert alle actieve mailboxen (Gmail & Outlook)
 * 2. Classificeert nog niet geclassificeerde e-mails (Heuristiek + LLM fallback)
 * 3. Stuurt alle goedgekeurde facturen door naar het boekhoudadres
 */
export async function runMasterSyncPipeline(
  options?: MasterPipelineOptions
): Promise<MasterPipelineSummary> {
  const startTime = Date.now();
  const supabase = options?.supabase || createAdminClient();
  const fetchFn = options?.fetchFn;
  const stopOnError = options?.stopOnError ?? false;

  const shouldSync = options?.steps?.sync !== false;
  const shouldClassify = options?.steps?.classify !== false;
  const shouldForward = options?.steps?.forward !== false;

  const summary: MasterPipelineSummary = {
    timestamp: new Date().toISOString(),
    durationMs: 0,
    success: true,
    stoppedEarly: false,
    steps: {
      sync: { executed: false, success: true, durationMs: 0 },
      classify: { executed: false, success: true, durationMs: 0 },
      forward: { executed: false, success: true, durationMs: 0 },
    },
    totals: {
      mailboxesSynced: 0,
      mailboxesFailed: 0,
      newEmails: 0,
      classified: 0,
      invoicesFound: 0,
      notInvoicesFound: 0,
      unsureFound: 0,
      classifyFailed: 0,
      forwarded: 0,
      forwardFailed: 0,
      forwardSkipped: 0,
      errorsCount: 0,
    },
    errors: [],
  };

  let hasError = false;

  // 1. Mailbox Synchronisatie
  if (shouldSync) {
    const stepStart = Date.now();
    summary.steps.sync.executed = true;
    try {
      const syncResult = await syncAllActiveMailboxes({
        ...options?.syncOptions,
        supabase,
        fetchFn,
      });
      const stepDuration = Date.now() - stepStart;
      const stepSuccess = syncResult.failed === 0;

      summary.steps.sync.success = stepSuccess;
      summary.steps.sync.durationMs = stepDuration;
      summary.steps.sync.summary = syncResult;

      summary.totals.mailboxesSynced = syncResult.synced;
      summary.totals.mailboxesFailed = syncResult.failed;
      summary.totals.newEmails = syncResult.totalNewEmails;

      if (!stepSuccess) {
        hasError = true;
        const errDesc =
          syncResult.errors
            .map((e) => `${e.email || e.id}: ${e.error}`)
            .join("; ") ||
          `${syncResult.failed} mailbox synchronisatie(s) mislukt`;
        summary.steps.sync.error = errDesc;
        summary.errors.push(`Sync stap: ${errDesc}`);
      }
    } catch (err: unknown) {
      hasError = true;
      const stepDuration = Date.now() - stepStart;
      const errMsg = err instanceof Error ? err.message : String(err);
      summary.steps.sync.success = false;
      summary.steps.sync.durationMs = stepDuration;
      summary.steps.sync.error = errMsg;
      summary.errors.push(`Sync stap uitzondering: ${errMsg}`);
    }

    if (hasError && stopOnError) {
      summary.stoppedEarly = true;
      summary.success = false;
      summary.durationMs = Date.now() - startTime;
      summary.totals.errorsCount =
        summary.errors.length + summary.totals.mailboxesFailed;
      return summary;
    }
  }

  // 2. Factuurclassificatie
  if (shouldClassify) {
    const stepStart = Date.now();
    summary.steps.classify.executed = true;
    try {
      const classifyResult = await classifyUnclassifiedEmails({
        ...options?.classifyOptions,
        supabaseClient: supabase,
      });
      const stepDuration = Date.now() - stepStart;
      const stepSuccess = classifyResult.failed === 0;

      summary.steps.classify.success = stepSuccess;
      summary.steps.classify.durationMs = stepDuration;
      summary.steps.classify.summary = classifyResult;

      summary.totals.classified = classifyResult.classified;
      summary.totals.invoicesFound = classifyResult.invoices;
      summary.totals.notInvoicesFound = classifyResult.notInvoices;
      summary.totals.unsureFound = classifyResult.unsure;
      summary.totals.classifyFailed = classifyResult.failed;

      if (!stepSuccess) {
        hasError = true;
        const errDesc =
          classifyResult.errors
            .map((e) => `${e.emailId}: ${e.error}`)
            .join("; ") ||
          `${classifyResult.failed} e-mail classificatie(s) mislukt`;
        summary.steps.classify.error = errDesc;
        summary.errors.push(`Classificatie stap: ${errDesc}`);
      }
    } catch (err: unknown) {
      hasError = true;
      const stepDuration = Date.now() - stepStart;
      const errMsg = err instanceof Error ? err.message : String(err);
      summary.steps.classify.success = false;
      summary.steps.classify.durationMs = stepDuration;
      summary.steps.classify.error = errMsg;
      summary.errors.push(`Classificatie stap uitzondering: ${errMsg}`);
    }

    if (hasError && stopOnError) {
      summary.stoppedEarly = true;
      summary.success = false;
      summary.durationMs = Date.now() - startTime;
      summary.totals.errorsCount =
        summary.errors.length +
        summary.totals.mailboxesFailed +
        summary.totals.classifyFailed;
      return summary;
    }
  }

  // 3. Facturen doorsturen
  if (shouldForward) {
    const stepStart = Date.now();
    summary.steps.forward.executed = true;
    try {
      const forwardResult = await forwardPendingInvoices({
        ...options?.forwardOptions,
        supabase,
        fetchFn,
      });
      const stepDuration = Date.now() - stepStart;
      const stepSuccess = forwardResult.failed === 0;

      summary.steps.forward.success = stepSuccess;
      summary.steps.forward.durationMs = stepDuration;
      summary.steps.forward.summary = forwardResult;

      summary.totals.forwarded = forwardResult.forwarded;
      summary.totals.forwardFailed = forwardResult.failed;
      summary.totals.forwardSkipped = forwardResult.skipped;

      if (!stepSuccess) {
        hasError = true;
        const errDesc =
          forwardResult.errors
            .map((e) => `${e.emailId}: ${e.error}`)
            .join("; ") ||
          `${forwardResult.failed} factuur verzending(en) mislukt`;
        summary.steps.forward.error = errDesc;
        summary.errors.push(`Forward stap: ${errDesc}`);
      }
    } catch (err: unknown) {
      hasError = true;
      const stepDuration = Date.now() - stepStart;
      const errMsg = err instanceof Error ? err.message : String(err);
      summary.steps.forward.success = false;
      summary.steps.forward.durationMs = stepDuration;
      summary.steps.forward.error = errMsg;
      summary.errors.push(`Forward stap uitzondering: ${errMsg}`);
    }
  }

  summary.durationMs = Date.now() - startTime;
  summary.success = !hasError;
  summary.totals.errorsCount =
    summary.errors.length +
    summary.totals.mailboxesFailed +
    summary.totals.classifyFailed +
    summary.totals.forwardFailed;

  return summary;
}
