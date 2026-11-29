import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  isTokenExpired,
  refreshProviderToken,
  getValidAccessToken,
  refreshConnectionToken,
  refreshAllExpiredConnections,
  TokenRefreshError,
} from "@/lib/tokens";
import { encryptToken } from "@/lib/crypto";
import { EmailConnectionRow } from "@/lib/database.types";

const TEST_ENCRYPTION_KEY =
  "5605357b9417a302688caff6c01c5a64bf7387f8aabfdcc1c0bf26a417cfb37a";

describe("Token Refresh Helper (lib/tokens.ts)", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      GOOGLE_CLIENT_ID: "mock-google-client-id",
      GOOGLE_CLIENT_SECRET: "mock-google-client-secret",
      AZURE_CLIENT_ID: "mock-azure-client-id",
      AZURE_CLIENT_SECRET: "mock-azure-client-secret",
    };
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  describe("isTokenExpired", () => {
    it("returns true when token_expires_at is null or undefined", () => {
      expect(isTokenExpired(null)).toBe(true);
      expect(isTokenExpired(undefined)).toBe(true);
    });

    it("returns true when token_expires_at is an invalid date string", () => {
      expect(isTokenExpired("invalid-date-string")).toBe(true);
    });

    it("returns true when the token is already in the past", () => {
      const past = new Date(Date.now() - 60 * 1000).toISOString();
      expect(isTokenExpired(past)).toBe(true);
    });

    it("returns true when the token expires within the buffer window (default 300s)", () => {
      const expiringSoon = new Date(Date.now() + 120 * 1000).toISOString(); // 2 min in future
      expect(isTokenExpired(expiringSoon)).toBe(true);
    });

    it("returns false when the token is well valid beyond the buffer window", () => {
      const validUntil = new Date(Date.now() + 3600 * 1000).toISOString(); // 1 hour in future
      expect(isTokenExpired(validUntil)).toBe(false);
    });

    it("respects custom bufferSeconds", () => {
      const inTwoMinutes = new Date(Date.now() + 120 * 1000).toISOString();
      // With a 60-second buffer, 120s is NOT expired
      expect(isTokenExpired(inTwoMinutes, 60)).toBe(false);
      // With a 180-second buffer, 120s IS expired
      expect(isTokenExpired(inTwoMinutes, 180)).toBe(true);
    });
  });

  describe("refreshProviderToken", () => {
    it("throws missing_token error when rawRefreshToken is empty", async () => {
      await expect(refreshProviderToken("gmail", "")).rejects.toThrowError(
        TokenRefreshError
      );
    });

    it("throws unsupported_provider error for imap", async () => {
      await expect(
        refreshProviderToken("imap", "mock-refresh-token")
      ).rejects.toMatchObject({
        code: "unsupported_provider",
      });
    });

    it("throws config_missing error if Google credentials are missing", async () => {
      delete process.env.GOOGLE_CLIENT_ID;
      await expect(
        refreshProviderToken("gmail", "mock-refresh-token")
      ).rejects.toMatchObject({
        code: "config_missing",
      });
    });

    it("refreshes Google token successfully", async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          access_token: "new-google-access-token",
          expires_in: 3600,
          token_type: "Bearer",
        }),
      });
      global.fetch = mockFetch;

      const result = await refreshProviderToken("gmail", "valid-google-refresh-token");

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://oauth2.googleapis.com/token");
      expect(options.method).toBe("POST");
      const body = options.body.toString();
      expect(body).toContain("grant_type=refresh_token");
      expect(body).toContain("client_id=mock-google-client-id");
      expect(body).toContain("refresh_token=valid-google-refresh-token");

      expect(result).toEqual({
        accessToken: "new-google-access-token",
        expiresIn: 3600,
        refreshToken: undefined,
      });
    });

    it("handles Google invalid_grant error and marks isRevoked: true", async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        text: async () =>
          JSON.stringify({
            error: "invalid_grant",
            error_description: "Token has been expired or revoked.",
          }),
      });

      await expect(
        refreshProviderToken("gmail", "revoked-refresh-token")
      ).rejects.toMatchObject({
        code: "invalid_grant",
        isRevoked: true,
        status: 400,
      });
    });

    it("refreshes Microsoft Outlook token successfully and preserves rotated refresh token", async () => {
      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          access_token: "new-ms-access-token",
          refresh_token: "rotated-ms-refresh-token",
          expires_in: 3600,
        }),
      });
      global.fetch = mockFetch;

      const result = await refreshProviderToken("outlook", "existing-ms-refresh-token");

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [url, options] = mockFetch.mock.calls[0];
      expect(url).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/token");
      expect(options.body.toString()).toContain("grant_type=refresh_token");
      expect(options.body.toString()).toContain("client_id=mock-azure-client-id");

      expect(result).toEqual({
        accessToken: "new-ms-access-token",
        expiresIn: 3600,
        refreshToken: "rotated-ms-refresh-token",
      });
    });

    it("handles Microsoft token revocation (AADSTS70008 / invalid_grant)", async () => {
      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        text: async () =>
          JSON.stringify({
            error: "invalid_grant",
            error_description: "AADSTS700082: The refresh token has expired due to inactivity.",
          }),
      });

      await expect(
        refreshProviderToken("outlook", "expired-ms-refresh-token")
      ).rejects.toMatchObject({
        code: "invalid_grant",
        isRevoked: true,
      });
    });
  });

  describe("getValidAccessToken", () => {
    it("returns decrypted existing token without refreshing if token is still valid", async () => {
      const originalToken = "valid-raw-access-token-123";
      const encryptedToken = encryptToken(originalToken);
      const mockFetch = vi.fn();
      global.fetch = mockFetch;

      const mockConnection: EmailConnectionRow = {
        id: "conn-1",
        user_id: "user-1",
        email_address: "salon@gmail.com",
        email_provider: "gmail",
        is_active: true,
        provider_auth_token: encryptedToken,
        provider_refresh_token: encryptToken("some-refresh-token"),
        token_expires_at: new Date(Date.now() + 1800 * 1000).toISOString(), // 30 min in future
        provider_auth_token_last_refresh: new Date().toISOString(),
        mailbox_last_sync: null,
      };

      const result = await getValidAccessToken(mockConnection);

      expect(result.accessToken).toBe(originalToken);
      expect(result.refreshed).toBe(false);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it("automatically refreshes and saves new token when existing token is expired", async () => {
      const expiredAt = new Date(Date.now() - 300 * 1000).toISOString();
      const mockConnection: EmailConnectionRow = {
        id: "conn-expired",
        user_id: "user-1",
        email_address: "salon@gmail.com",
        email_provider: "gmail",
        is_active: true,
        provider_auth_token: encryptToken("old-expired-token"),
        provider_refresh_token: encryptToken("my-google-refresh-token"),
        token_expires_at: expiredAt,
        provider_auth_token_last_refresh: null,
        mailbox_last_sync: null,
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          access_token: "fresh-google-access-token",
          expires_in: 3600,
        }),
      });

      const mockUpdate = vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValue({ error: null }),
      });
      const mockSupabase: any = {
        from: vi.fn().mockReturnValue({
          update: mockUpdate,
        }),
      };

      const result = await getValidAccessToken(mockConnection, {
        supabase: mockSupabase,
      });

      expect(result.accessToken).toBe("fresh-google-access-token");
      expect(result.refreshed).toBe(true);

      // Verify update called
      expect(mockSupabase.from).toHaveBeenCalledWith("emailconnection");
      expect(mockUpdate).toHaveBeenCalledTimes(1);
      const updateData = mockUpdate.mock.calls[0][0];
      expect(updateData.is_active).toBe(true);
      expect(updateData.token_expires_at).toBeTruthy();
      expect(updateData.provider_auth_token).not.toBe("fresh-google-access-token"); // Must be encrypted
    });

    it("forces refresh when force: true option is provided, even if not expired", async () => {
      const mockConnection: EmailConnectionRow = {
        id: "conn-force",
        user_id: "user-1",
        email_address: "salon@outlook.com",
        email_provider: "outlook",
        is_active: true,
        provider_auth_token: encryptToken("valid-token"),
        provider_refresh_token: encryptToken("ms-refresh-token"),
        token_expires_at: new Date(Date.now() + 2000 * 1000).toISOString(),
        provider_auth_token_last_refresh: null,
        mailbox_last_sync: null,
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          access_token: "new-forced-access-token",
          expires_in: 3600,
        }),
      });

      const mockUpdate = vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValue({ error: null }),
      });
      const mockSupabase: any = {
        from: vi.fn().mockReturnValue({
          update: mockUpdate,
        }),
      };

      const result = await refreshConnectionToken(mockConnection, {
        supabase: mockSupabase,
      });

      expect(result.accessToken).toBe("new-forced-access-token");
      expect(result.refreshed).toBe(true);
    });

    it("marks connection is_active: false in database when provider returns invalid_grant", async () => {
      const mockConnection: EmailConnectionRow = {
        id: "conn-revoked",
        user_id: "user-1",
        email_address: "salon@gmail.com",
        email_provider: "gmail",
        is_active: true,
        provider_auth_token: null,
        provider_refresh_token: encryptToken("revoked-token"),
        token_expires_at: null,
        provider_auth_token_last_refresh: null,
        mailbox_last_sync: null,
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        text: async () => JSON.stringify({ error: "invalid_grant" }),
      });

      const mockEq = vi.fn().mockResolvedValue({ error: null });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      const mockSupabase: any = {
        from: vi.fn().mockReturnValue({
          update: mockUpdate,
        }),
      };

      await expect(
        getValidAccessToken(mockConnection, { supabase: mockSupabase })
      ).rejects.toMatchObject({
        code: "invalid_grant",
        isRevoked: true,
      });

      // Verify connection was deactivated
      expect(mockUpdate).toHaveBeenCalledWith({ is_active: false });
      expect(mockEq).toHaveBeenCalledWith("id", "conn-revoked");
    });

    it("fetches connection by ID when string ID is passed", async () => {
      const mockConnection: EmailConnectionRow = {
        id: "conn-uuid-123",
        user_id: "user-1",
        email_address: "salon@gmail.com",
        email_provider: "gmail",
        is_active: true,
        provider_auth_token: encryptToken("my-current-token"),
        provider_refresh_token: encryptToken("refresh-123"),
        token_expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        provider_auth_token_last_refresh: null,
        mailbox_last_sync: null,
      };

      const mockSupabase: any = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              single: vi.fn().mockResolvedValue({
                data: mockConnection,
                error: null,
              }),
            }),
          }),
        }),
      };

      const result = await getValidAccessToken("conn-uuid-123", {
        supabase: mockSupabase,
      });

      expect(result.accessToken).toBe("my-current-token");
      expect(result.refreshed).toBe(false);
    });
  });

  describe("refreshAllExpiredConnections", () => {
    it("fetches active connections, refreshes only expired ones, and returns summary", async () => {
      const validConn: EmailConnectionRow = {
        id: "conn-valid",
        user_id: "u1",
        email_address: "valid@gmail.com",
        email_provider: "gmail",
        is_active: true,
        provider_auth_token: encryptToken("valid-token"),
        provider_refresh_token: encryptToken("refresh-1"),
        token_expires_at: new Date(Date.now() + 3600 * 1000).toISOString(),
        provider_auth_token_last_refresh: null,
        mailbox_last_sync: null,
      };

      const expiredConn: EmailConnectionRow = {
        id: "conn-expired",
        user_id: "u2",
        email_address: "expired@outlook.com",
        email_provider: "outlook",
        is_active: true,
        provider_auth_token: encryptToken("expired-token"),
        provider_refresh_token: encryptToken("refresh-2"),
        token_expires_at: new Date(Date.now() - 1000).toISOString(),
        provider_auth_token_last_refresh: null,
        mailbox_last_sync: null,
      };

      global.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          access_token: "new-token-batch",
          expires_in: 3600,
        }),
      });

      const mockSupabase: any = {
        from: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              in: vi.fn().mockResolvedValue({
                data: [validConn, expiredConn],
                error: null,
              }),
            }),
          }),
          update: vi.fn().mockReturnValue({
            eq: vi.fn().mockResolvedValue({ error: null }),
          }),
        }),
      };

      const summary = await refreshAllExpiredConnections({
        supabase: mockSupabase,
      });

      expect(summary.totalChecked).toBe(1); // Only expiredConn checked
      expect(summary.refreshed).toBe(1);
      expect(summary.failed).toBe(0);
      expect(summary.errors).toHaveLength(0);
    });
  });
});
