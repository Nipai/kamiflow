import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runMasterSyncPipeline } from "@/lib/pipeline";
import { fetchEmailsForConnection } from "@/lib/mail";
import { classifyUnclassifiedEmails } from "@/lib/classification";
import { forwardPendingInvoices } from "@/lib/forwarding";
import { EmailConnectionRow } from "@/lib/database.types";
import { verifyCronSecret } from "@/lib/cron";

export async function POST(request: NextRequest) {
  try {
    const adminClient = createAdminClient();

    // 1. Controleer of er een ingelogde gebruiker is
    let userId: string | null = null;
    try {
      const userClient = createClient();
      const {
        data: { user },
      } = await userClient.auth.getUser();
      if (user) {
        userId = user.id;
      }
    } catch {
      // In headless of cron requests is er geen cookiesessie
    }

    // 2. Als er een specifieke gebruiker is, synchroniseer alleen de mailboxen van deze gebruiker
    if (userId) {
      const { data: conns, error: connError } = await adminClient
        .from("emailconnection")
        .select("*")
        .eq("user_id", userId)
        .eq("is_active", true);

      if (connError) {
        throw new Error(`Fout bij ophalen mailboxen: ${connError.message}`);
      }

      let totalNewEmails = 0;
      const connections = (conns || []) as EmailConnectionRow[];

      for (const conn of connections) {
        try {
          const res = await fetchEmailsForConnection(conn, {
            supabase: adminClient,
          });
          totalNewEmails += res.newEmailsSaved;
        } catch (connErr) {
          console.error(`Fout bij syncen van mailbox ${conn.email_address}:`, connErr);
        }
      }

      // Classificeer eventuele nieuwe e-mails
      const classRes = await classifyUnclassifiedEmails({
        supabaseClient: adminClient,
      });

      // Stuur goedgekeurde facturen door
      const forwardRes = await forwardPendingInvoices({
        supabase: adminClient,
      });

      return NextResponse.json({
        success: true,
        message: `Synchronisatie voltooid: ${connections.length} mailbox(en) gecheckt, ${totalNewEmails} nieuwe mail(s), ${forwardRes.forwarded} factuur/facturen doorgestuurd.`,
        summary: {
          mailboxesSynced: connections.length,
          newEmails: totalNewEmails,
          classified: classRes.classified,
          invoicesFound: classRes.invoices,
          forwarded: forwardRes.forwarded,
        },
      });
    }

    // 3. Fallback: Run master pipeline over alle actieve mailboxen (vereist geldig cron-geheim)
    const cronSecret = process.env.CRON_SECRET;
    if (cronSecret && !verifyCronSecret(request, cronSecret)) {
      return NextResponse.json(
        {
          success: false,
          error: "Niet geautoriseerd: log in of geef een geldig cron-geheim mee",
        },
        { status: 401 }
      );
    }

    const masterSummary = await runMasterSyncPipeline({
      supabase: adminClient,
      stopOnError: false,
    });

    return NextResponse.json({
      success: masterSummary.success,
      message: `Master sync voltooid: ${masterSummary.totals.newEmails} nieuwe mail(s), ${masterSummary.totals.forwarded} factuur/facturen doorgestuurd.`,
      summary: masterSummary.totals,
    });
  } catch (error: any) {
    console.error("Fout in POST /api/sync:", error);
    return NextResponse.json(
      {
        success: false,
        error: error.message || "Fout tijdens synchronisatie",
      },
      { status: 500 }
    );
  }
}
