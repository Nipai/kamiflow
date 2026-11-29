import { SupabaseClient } from "@supabase/supabase-js";
import { OAUTH_CONFIG } from "@/lib/oauth";
import { encryptToken, decryptToken } from "@/lib/crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { Database, EmailConnectionRow, Provider } from "@/lib/database.types";

export type TokenRefreshErrorCode =
  | "missing_token"
  | "invalid_grant"
  | "network_error"
  | "config_missing"
  | "unsupported_provider"
  | "database_error"
  | "unknown";

export class TokenRefreshError extends Error {
  public readonly code: TokenRefreshErrorCode;
  public readonly isRevoked: boolean;
  public readonly status?: number;

  constructor(
    message: string,
    options?: {
      code?: TokenRefreshErrorCode;
      isRevoked?: boolean;
      status?: number;
    }
  ) {
    super(message);
    this.name = "TokenRefreshError";
    this.code = options?.code || "unknown";
    this.isRevoked = Boolean(options?.isRevoked);
    this.status = options?.status;
  }
}

export interface RefreshedTokenData {
  accessToken: string;
  expiresIn: number;
  refreshToken?: string;
}

export interface TokenAccessResult {
  accessToken: string;
  refreshed: boolean;
  expiresAt: string | null;
}

export interface BatchRefreshSummary {
  totalChecked: number;
  refreshed: number;
  failed: number;
  errors: Array<{
    id: string;
    email: string;
    error: string;
    isRevoked: boolean;
  }>;
}

/**
 * Controleert of een token verlopen is (of binnen de buffertijd zal verlopen).
 * Standaard buffer is 300 seconden (5 minuten).
 */
export function isTokenExpired(
  tokenExpiresAt: string | null | undefined,
  bufferSeconds = 300
): boolean {
  if (!tokenExpiresAt) {
    return true;
  }

  const expiryTime = new Date(tokenExpiresAt).getTime();
  if (Number.isNaN(expiryTime)) {
    return true;
  }

  return expiryTime - bufferSeconds * 1000 <= Date.now();
}

/**
 * Voert de HTTP token refresh request uit naar de OAuth provider (Google of Microsoft).
 */
export async function refreshProviderToken(
  provider: Provider,
  rawRefreshToken: string
): Promise<RefreshedTokenData> {
  if (!rawRefreshToken) {
    throw new TokenRefreshError("Geen refresh token aanwezig voor de provider.", {
      code: "missing_token",
    });
  }

  if (provider === "gmail") {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      throw new TokenRefreshError(
        "GOOGLE_CLIENT_ID of GOOGLE_CLIENT_SECRET ontbreekt in environment variables.",
        { code: "config_missing" }
      );
    }

    let response: Response;
    try {
      response = await fetch(OAUTH_CONFIG.gmail.tokenUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: rawRefreshToken,
          grant_type: "refresh_token",
        }),
      });
    } catch (networkErr: any) {
      throw new TokenRefreshError(
        `Netwerkfout bij verversen Google OAuth token: ${networkErr.message}`,
        { code: "network_error" }
      );
    }

    if (!response.ok) {
      const errText = await response.text();
      let isRevoked = false;
      let parsedError = "Token request failed";

      try {
        const json = JSON.parse(errText);
        parsedError = json.error_description || json.error || errText;
        if (json.error === "invalid_grant") {
          isRevoked = true;
        }
      } catch {
        parsedError = errText;
      }

      if (parsedError.includes("invalid_grant") || parsedError.includes("Token has been expired or revoked")) {
        isRevoked = true;
      }

      throw new TokenRefreshError(
        `Google token refresh mislukt (${response.status}): ${parsedError}`,
        {
          code: isRevoked ? "invalid_grant" : "unknown",
          isRevoked,
          status: response.status,
        }
      );
    }

    const data = await response.json();
    if (!data.access_token) {
      throw new TokenRefreshError("Geen access_token ontvangen van Google.", {
        code: "invalid_grant",
      });
    }

    const expiresIn =
      typeof data.expires_in === "number"
        ? data.expires_in
        : parseInt(data.expires_in, 10) || 3600;

    return {
      accessToken: data.access_token,
      expiresIn,
      refreshToken: data.refresh_token,
    };
  }

  if (provider === "outlook") {
    const clientId = process.env.AZURE_CLIENT_ID || process.env.MICROSOFT_CLIENT_ID;
    const clientSecret = process.env.AZURE_CLIENT_SECRET || process.env.MICROSOFT_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      throw new TokenRefreshError(
        "AZURE_CLIENT_ID of AZURE_CLIENT_SECRET ontbreekt in environment variables.",
        { code: "config_missing" }
      );
    }

    let response: Response;
    try {
      response = await fetch(OAUTH_CONFIG.outlook.tokenUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          refresh_token: rawRefreshToken,
          grant_type: "refresh_token",
          scope: OAUTH_CONFIG.outlook.scopes,
        }),
      });
    } catch (networkErr: any) {
      throw new TokenRefreshError(
        `Netwerkfout bij verversen Microsoft OAuth token: ${networkErr.message}`,
        { code: "network_error" }
      );
    }

    if (!response.ok) {
      const errText = await response.text();
      let isRevoked = false;
      let parsedError = "Token request failed";

      try {
        const json = JSON.parse(errText);
        parsedError = json.error_description || json.error || errText;
        if (json.error === "invalid_grant") {
          isRevoked = true;
        }
      } catch {
        parsedError = errText;
      }

      if (parsedError.includes("invalid_grant") || parsedError.includes("AADSTS70008") || parsedError.includes("revoked")) {
        isRevoked = true;
      }

      throw new TokenRefreshError(
        `Microsoft token refresh mislukt (${response.status}): ${parsedError}`,
        {
          code: isRevoked ? "invalid_grant" : "unknown",
          isRevoked,
          status: response.status,
        }
      );
    }

    const data = await response.json();
    if (!data.access_token) {
      throw new TokenRefreshError("Geen access_token ontvangen van Microsoft.", {
        code: "invalid_grant",
      });
    }

    const expiresIn =
      typeof data.expires_in === "number"
        ? data.expires_in
        : parseInt(data.expires_in, 10) || 3600;

    return {
      accessToken: data.access_token,
      expiresIn,
      refreshToken: data.refresh_token,
    };
  }

  throw new TokenRefreshError(
    `Provider '${provider}' ondersteunt geen OAuth token refresh flow.`,
    { code: "unsupported_provider" }
  );
}

/**
 * Haalt een gegarandeerd geldig (ontsleuteld) access token op voor een e-mailconnectie.
 * Indien het huidige token (bijna) verlopen is of force=true, wordt het token automatisch ververst,
 * versleuteld opgeslagen in Supabase en geretourneerd.
 */
export async function getValidAccessToken(
  connectionOrId: EmailConnectionRow | string,
  options?: {
    bufferSeconds?: number;
    force?: boolean;
    supabase?: SupabaseClient<Database>;
  }
): Promise<TokenAccessResult> {
  const supabase = options?.supabase || createAdminClient();
  let connection: EmailConnectionRow;

  if (typeof connectionOrId === "string") {
    const { data, error } = await supabase
      .from("emailconnection")
      .select("*")
      .eq("id", connectionOrId)
      .single();

    if (error || !data) {
      throw new TokenRefreshError(
        `E-mailconnectie met ID '${connectionOrId}' kon niet worden gevonden: ${error?.message || "Not found"}`,
        { code: "database_error" }
      );
    }
    connection = data as EmailConnectionRow;
  } else {
    connection = connectionOrId;
  }

  const bufferSeconds = options?.bufferSeconds ?? 300;
  const isExpired = isTokenExpired(connection.token_expires_at, bufferSeconds);

  // Als het bestaande token nog geldig is en force niet waar is: probeer direct te ontsleutelen
  if (!options?.force && !isExpired && connection.provider_auth_token) {
    try {
      const decryptedAccess = decryptToken(connection.provider_auth_token);
      if (decryptedAccess) {
        return {
          accessToken: decryptedAccess,
          refreshed: false,
          expiresAt: connection.token_expires_at,
        };
      }
    } catch {
      // Indien ontsleutelen van bestaand access token faalt (bijv. corrupte payload),
      // vallen we automatisch door naar refresh hieronder.
    }
  }

  // Refresh is vereist
  if (!connection.provider_refresh_token) {
    throw new TokenRefreshError(
      `E-mailconnectie voor ${connection.email_address} heeft geen refresh token opgeslagen. Opnieuw koppelen vereist.`,
      { code: "missing_token", isRevoked: true }
    );
  }

  let decryptedRefreshToken: string;
  try {
    decryptedRefreshToken = decryptToken(connection.provider_refresh_token);
  } catch (decErr: any) {
    throw new TokenRefreshError(
      `Kon refresh token voor ${connection.email_address} niet ontsleutelen: ${decErr.message}`,
      { code: "missing_token", isRevoked: true }
    );
  }

  try {
    const refreshed = await refreshProviderToken(
      connection.email_provider,
      decryptedRefreshToken
    );

    const now = new Date();
    const expiresAt = new Date(now.getTime() + refreshed.expiresIn * 1000).toISOString();
    const encryptedAccessToken = encryptToken(refreshed.accessToken);

    const updatePayload: Database["public"]["Tables"]["emailconnection"]["Update"] = {
      provider_auth_token: encryptedAccessToken,
      token_expires_at: expiresAt,
      provider_auth_token_last_refresh: now.toISOString(),
      is_active: true,
    };

    // Indien de provider een geroteerd refresh token meestuurde (zoals Microsoft vaak doet)
    if (refreshed.refreshToken) {
      updatePayload.provider_refresh_token = encryptToken(refreshed.refreshToken);
    }

    const { error: updateError } = await supabase
      .from("emailconnection")
      .update(updatePayload)
      .eq("id", connection.id);

    if (updateError) {
      throw new TokenRefreshError(
        `Fout bij updaten van e-mailconnectie in database: ${updateError.message}`,
        { code: "database_error" }
      );
    }

    return {
      accessToken: refreshed.accessToken,
      refreshed: true,
      expiresAt,
    };
  } catch (err: any) {
    // Indien de provider meldt dat de autorisatie is ingetrokken (invalid_grant),
    // deactiveren we de verbinding automatisch zodat we niet nodeloos blijven pollen.
    if (err instanceof TokenRefreshError && err.isRevoked) {
      try {
        await supabase
          .from("emailconnection")
          .update({ is_active: false })
          .eq("id", connection.id);
      } catch (dbErr) {
        console.error("Kon emailconnection status niet op inactief zetten:", dbErr);
      }
    }
    throw err;
  }
}

/**
 * Forceert een token refresh voor een specifieke connectie.
 */
export async function refreshConnectionToken(
  connection: EmailConnectionRow,
  options?: {
    supabase?: SupabaseClient<Database>;
  }
): Promise<TokenAccessResult> {
  return getValidAccessToken(connection, {
    force: true,
    supabase: options?.supabase,
  });
}

/**
 * Batch-helper voor background cron jobs / workers:
 * Haalt alle actieve Gmail en Outlook koppelingen op die verlopen zijn (of binnenkort verlopen)
 * en ververst deze in parallel.
 */
export async function refreshAllExpiredConnections(
  options?: {
    bufferSeconds?: number;
    supabase?: SupabaseClient<Database>;
  }
): Promise<BatchRefreshSummary> {
  const supabase = options?.supabase || createAdminClient();
  const bufferSeconds = options?.bufferSeconds ?? 300;

  const { data: connections, error } = await supabase
    .from("emailconnection")
    .select("*")
    .eq("is_active", true)
    .in("email_provider", ["gmail", "outlook"]);

  if (error || !connections) {
    throw new TokenRefreshError(
      `Fout bij ophalen van actieve emailconnecties: ${error?.message || "Geen verbinding"}`,
      { code: "database_error" }
    );
  }

  const expiredConnections = (connections as EmailConnectionRow[]).filter((conn) =>
    isTokenExpired(conn.token_expires_at, bufferSeconds)
  );

  const summary: BatchRefreshSummary = {
    totalChecked: expiredConnections.length,
    refreshed: 0,
    failed: 0,
    errors: [],
  };

  const results = await Promise.allSettled(
    expiredConnections.map(async (conn) => {
      return getValidAccessToken(conn, {
        bufferSeconds,
        force: true,
        supabase,
      });
    })
  );

  results.forEach((res, index) => {
    const conn = expiredConnections[index];
    if (res.status === "fulfilled") {
      summary.refreshed += 1;
    } else {
      summary.failed += 1;
      const err = res.reason;
      const isRevoked = err instanceof TokenRefreshError ? err.isRevoked : false;
      summary.errors.push({
        id: conn.id,
        email: conn.email_address,
        error: err?.message || String(err),
        isRevoked,
      });
    }
  });

  return summary;
}
