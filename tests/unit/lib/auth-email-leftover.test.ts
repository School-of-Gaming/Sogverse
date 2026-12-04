import { describe, it, expect, vi, beforeEach } from "vitest";

// An address held by an auth user with no profile is a sign-in that never
// became an account. The create and the address change both free it by
// deleting that row and retrying once — and never by adopting it, because the
// row may carry a stranger's provider identity on that address. An address
// held by an account still refuses with GoTrue's own error.

import {
  createAuthUserReplacingLeftover,
  updateAuthUserReplacingLeftover,
} from "@/lib/auth-email.server";

const NEW_USER_ID = "11111111-1111-4111-8111-111111111111";
const LEFTOVER_ID = "22222222-2222-4222-8222-222222222222";
const ACCOUNT_ID = "33333333-3333-4333-8333-333333333333";

const EMAIL_EXISTS = {
  code: "email_exists",
  message: "A user with this email address has already been registered",
};

const mockCreateUser = vi.fn();
const mockUpdateUserById = vi.fn();
const mockDeleteUser = vi.fn();
const mockRpc = vi.fn();

const admin: Parameters<typeof createAuthUserReplacingLeftover>[0] = {
  auth: {
    admin: {
      createUser: (...args: unknown[]) => mockCreateUser(...args),
      updateUserById: (...args: unknown[]) => mockUpdateUserById(...args),
      deleteUser: (...args: unknown[]) => mockDeleteUser(...args),
    },
  },
  rpc: (...args: unknown[]) => mockRpc(...args),
};

const created = { data: { user: { id: NEW_USER_ID } }, error: null };
const refused = { data: { user: null }, error: EMAIL_EXISTS };

/** Every write the helper made to the auth API, in order. */
function authWrites(): string[] {
  return [
    ...mockCreateUser.mock.invocationCallOrder.map((n) => [n, "create"] as const),
    ...mockUpdateUserById.mock.invocationCallOrder.map((n) => [n, "update"] as const),
    ...mockDeleteUser.mock.invocationCallOrder.map((n) => [n, "delete"] as const),
  ]
    .sort(([a], [b]) => a - b)
    .map(([, name]) => name);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDeleteUser.mockResolvedValue({ data: { user: null }, error: null });
  mockRpc.mockResolvedValue({ data: null, error: null });
});

describe("createAuthUserReplacingLeftover", () => {
  const attributes = {
    email: "parent@example.test",
    password: "a-long-enough-password",
    email_confirm: true,
  };

  it("creates once and looks nothing up when the address is free", async () => {
    mockCreateUser.mockResolvedValue(created);

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(created);
    expect(mockCreateUser).toHaveBeenCalledTimes(1);
    expect(mockCreateUser).toHaveBeenCalledWith(attributes);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("deletes a leftover holding the address and creates a fresh row", async () => {
    mockCreateUser.mockResolvedValueOnce(refused).mockResolvedValueOnce(created);
    mockRpc.mockResolvedValue({ data: LEFTOVER_ID, error: null });

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(created);
    expect(mockRpc).toHaveBeenCalledWith("leftover_auth_user_for_email", {
      p_email: "parent@example.test",
    });
    expect(mockDeleteUser).toHaveBeenCalledWith(LEFTOVER_ID);
    expect(authWrites()).toEqual(["create", "delete", "create"]);
    // The retry is the same create, word for word.
    expect(mockCreateUser.mock.calls[1][0]).toEqual(attributes);
  });

  it("never adopts the leftover — no password set on it, no update to it", async () => {
    mockCreateUser.mockResolvedValueOnce(refused).mockResolvedValueOnce(created);
    mockRpc.mockResolvedValue({ data: LEFTOVER_ID, error: null });

    await createAuthUserReplacingLeftover(admin, attributes);

    expect(mockUpdateUserById).not.toHaveBeenCalled();
  });

  it("returns GoTrue's refusal unchanged when an account holds the address", async () => {
    mockCreateUser.mockResolvedValue(refused);
    mockRpc.mockResolvedValue({ data: null, error: null });

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(refused);
    expect(mockCreateUser).toHaveBeenCalledTimes(1);
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("retries only once, returning the second refusal as it is", async () => {
    mockCreateUser.mockResolvedValue(refused);
    mockRpc.mockResolvedValue({ data: LEFTOVER_ID, error: null });

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(refused);
    expect(mockCreateUser).toHaveBeenCalledTimes(2);
    expect(mockDeleteUser).toHaveBeenCalledTimes(1);
  });

  it("looks nothing up for a refusal that is not about the address", async () => {
    const weak = { data: { user: null }, error: { code: "weak_password" } };
    mockCreateUser.mockResolvedValue(weak);

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(weak);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("throws rather than report a duplicate when the lookup fails", async () => {
    mockCreateUser.mockResolvedValue(refused);
    mockRpc.mockResolvedValue({ data: null, error: { message: "boom" } });

    await expect(createAuthUserReplacingLeftover(admin, attributes)).rejects.toEqual({
      message: "boom",
    });
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("throws, and does not retry, when the leftover cannot be deleted", async () => {
    mockCreateUser.mockResolvedValue(refused);
    mockRpc.mockResolvedValue({ data: LEFTOVER_ID, error: null });
    mockDeleteUser.mockResolvedValue({ data: { user: null }, error: { message: "nope" } });

    await expect(createAuthUserReplacingLeftover(admin, attributes)).rejects.toEqual({
      message: "nope",
    });
    expect(mockCreateUser).toHaveBeenCalledTimes(1);
  });
});

describe("updateAuthUserReplacingLeftover", () => {
  const attributes = { email: "new@example.test", email_confirm: true };
  const updated = { data: { user: { id: ACCOUNT_ID } }, error: null };

  it("updates once when the address is free", async () => {
    mockUpdateUserById.mockResolvedValue(updated);

    const result = await updateAuthUserReplacingLeftover(admin, ACCOUNT_ID, attributes);

    expect(result).toBe(updated);
    expect(mockUpdateUserById).toHaveBeenCalledWith(ACCOUNT_ID, attributes);
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it("deletes a leftover holding the new address and moves the account onto it", async () => {
    mockUpdateUserById.mockResolvedValueOnce(refused).mockResolvedValueOnce(updated);
    mockRpc.mockResolvedValue({ data: LEFTOVER_ID, error: null });

    const result = await updateAuthUserReplacingLeftover(admin, ACCOUNT_ID, attributes);

    expect(result).toBe(updated);
    expect(mockRpc).toHaveBeenCalledWith("leftover_auth_user_for_email", {
      p_email: "new@example.test",
    });
    expect(mockDeleteUser).toHaveBeenCalledWith(LEFTOVER_ID);
    expect(authWrites()).toEqual(["update", "delete", "update"]);
    // Both writes target the account moving, never the leftover.
    expect(mockUpdateUserById.mock.calls.map(([id]) => id)).toEqual([
      ACCOUNT_ID,
      ACCOUNT_ID,
    ]);
  });

  it("returns GoTrue's refusal unchanged when an account holds the new address", async () => {
    mockUpdateUserById.mockResolvedValue(refused);

    const result = await updateAuthUserReplacingLeftover(admin, ACCOUNT_ID, attributes);

    expect(result).toBe(refused);
    expect(mockUpdateUserById).toHaveBeenCalledTimes(1);
    expect(mockDeleteUser).not.toHaveBeenCalled();
  });

  it("looks nothing up for a write that moves no address", async () => {
    mockUpdateUserById.mockResolvedValue(refused);

    await updateAuthUserReplacingLeftover(admin, ACCOUNT_ID, { password: "x" });

    expect(mockRpc).not.toHaveBeenCalled();
  });
});
