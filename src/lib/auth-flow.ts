// Supabase invitations use implicit callbacks; app-requested links use PKCE.
// Let the SDK validate/exchange credentials. This helper only selects routing mode.
export function authUrlState(hash: string, search: string) {
  const implicit = /(^#|&)access_token=/.test(hash);
  const query = new URLSearchParams(search);
  return {
    flowType: implicit ? ("implicit" as const) : ("pkce" as const),
    isCallback:
      implicit ||
      query.has("code") ||
      /(^#|&)error=/.test(hash) ||
      query.has("error"),
  };
}
