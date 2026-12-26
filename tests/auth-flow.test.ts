import { describe, it, expect } from "vitest";
import { authUrlState } from "../src/lib/auth-flow";
describe("authentication callback routing", () => {
  it("uses PKCE for normal routes and authorization-code callbacks", () => {
    expect(authUrlState("#/workspace", "")).toEqual({
      flowType: "pkce",
      isCallback: false,
    });
    expect(authUrlState("#/workspace", "?code=synthetic-code")).toEqual({
      flowType: "pkce",
      isCallback: true,
    });
  });
  it("accepts invitation-style implicit callbacks through the SDK", () => {
    expect(
      authUrlState(
        "#access_token=synthetic-token&refresh_token=synthetic-refresh",
        "",
      ),
    ).toEqual({ flowType: "implicit", isCallback: true });
  });
  it("routes expired invitation errors back to sign-in", () => {
    expect(
      authUrlState("#error=access_denied&error_code=otp_expired", "")
        .isCallback,
    ).toBe(true);
  });
});
