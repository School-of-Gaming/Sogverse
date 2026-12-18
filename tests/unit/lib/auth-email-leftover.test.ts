import { describe, it, expect, vi, beforeEach } from "vitest";

// An address held by an auth user with no profile is a sign-in that never
// became an account. The create and the address change both free it by
// deleting that row and retrying once — and never by adopting it, because the
// row may carry a stranger's provider identity on that address. An address
// held by an account refuses as already registered.
//
// GoTrue's error is not trusted to say which: its duplicate check can miss a
// holder that the unique index on the address still catches, and the write
// then fails with a generic server error. So any failure is followed by asking
// the database who holds the address.

import {
  createAuthUserReplacingLeftover,
  isEmailAlreadyRegistered,
  updateAuthUserReplacingLeftover,
} from "@/lib/auth-email.server";
import { expectLogged } from "../../helpers/console";

const NEW_USER_ID = "11111111-1111-4111-8111-111111111111";
const LEFTOVER_ID = "22222222-2222-4222-8222-222222222222";
const ACCOUNT_ID = "33333333-3333-4333-8333-333333333333";

const EMAIL_EXISTS = {
  code: "email_exists",
  message: "A user with this email address has already been registered",
};

const mockCreateUser = vi.fn();
const mockUpdateUserById = vi.fn();
const mockRpc = vi.fn();

const admin: Parameters<typeof createAuthUserReplacingLeftover>[0] = {
  auth: {
    admin: {
      createUser: (...args: unknown[]) => mockCreateUser(...args),
      updateUserById: (...args: unknown[]) => mockUpdateUserById(...args),
    },
  },
  rpc: (...args: unknown[]) => mockRpc(...args),
};

/** The line the helper logs each time it deletes the leftover. */
const LEFTOVER_DELETED = `[auth-email] deleted leftover auth user ${LEFTOVER_ID}`;

const created = { data: { user: { id: NEW_USER_ID } }, error: null };
const refused = { data: { user: null }, error: EMAIL_EXISTS };
/**
 * What GoTrue answers when its duplicate check misses the holder and the
 * unique index on the address refuses the write instead.
 */
const generic = {
  data: { user: null },
  error: { code: "unexpected_failure", status: 500, message: "Error updating user" },
};

/**
 * The database's two answers: the leftover delete (the id it deleted, or null
 * when the holder is an account or there is none) and the holder lookup.
 */
let deletedId: string | null = null;
let holderId: string | null = null;

const RPC_NAMES: Record<string, string> = {
  delete_leftover_auth_user: "delete",
  auth_user_for_email: "lookup",
};

/**
 * Every write and database call the helper made, in order. The leftover's
 * delete is one RPC, which checks for a profile and deletes under one lock.
 */
function authWrites(): string[] {
  return [
    ...mockCreateUser.mock.invocationCallOrder.map((n) => [n, "create"] as const),
    ...mockUpdateUserById.mock.invocationCallOrder.map((n) => [n, "update"] as const),
    ...mockRpc.mock.invocationCallOrder.map(
      (n, i) => [n, RPC_NAMES[String(mockRpc.mock.calls[i][0])]] as const,
    ),
  ]
    .sort(([a], [b]) => a - b)
    .map(([, name]) => name);
}

beforeEach(() => {
  vi.clearAllMocks();
  deletedId = null;
  holderId = null;
  mockRpc.mockImplementation((fn: string) => {
    if (fn === "delete_leftover_auth_user") {
      return Promise.resolve({ data: deletedId, error: null });
    }
    if (fn === "auth_user_for_email") {
      return Promise.resolve({ data: holderId, error: null });
    }
    throw new Error(`Unexpected rpc: ${fn}`);
  });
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
    deletedId = LEFTOVER_ID;

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(created);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expect(mockRpc).toHaveBeenCalledWith("delete_leftover_auth_user", {
      p_email: "parent@example.test",
    });
    expect(authWrites()).toEqual(["create", "delete", "create"]);
    // The retry is the same create, word for word.
    expect(mockCreateUser.mock.calls[1][0]).toEqual(attributes);
    expectLogged("warn", LEFTOVER_DELETED);
  });

  it("never adopts the leftover — no password set on it, no update to it", async () => {
    mockCreateUser.mockResolvedValueOnce(refused).mockResolvedValueOnce(created);
    deletedId = LEFTOVER_ID;

    await createAuthUserReplacingLeftover(admin, attributes);

    expect(mockUpdateUserById).not.toHaveBeenCalled();
    expectLogged("warn", LEFTOVER_DELETED);
  });

  it("returns GoTrue's refusal unchanged when an account holds the address", async () => {
    mockCreateUser.mockResolvedValue(refused);
    holderId = ACCOUNT_ID;

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(refused);
    expect(mockCreateUser).toHaveBeenCalledTimes(1);
    // GoTrue already said so: nothing to look up.
    expect(authWrites()).toEqual(["create", "delete"]);
  });

  it("retries only once, returning the second refusal as it is", async () => {
    mockCreateUser.mockResolvedValue(refused);
    deletedId = LEFTOVER_ID;

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(refused);
    expect(mockCreateUser).toHaveBeenCalledTimes(2);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    expectLogged("warn", LEFTOVER_DELETED);
  });

  it("deletes a leftover that GoTrue's generic failure hid, and creates a fresh row", async () => {
    mockCreateUser.mockResolvedValueOnce(generic).mockResolvedValueOnce(created);
    deletedId = LEFTOVER_ID;

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(created);
    expect(authWrites()).toEqual(["create", "delete", "create"]);
    expectLogged("warn", LEFTOVER_DELETED);
  });

  it("reports the address as taken when a generic failure hid an account holding it", async () => {
    mockCreateUser.mockResolvedValue(generic);
    holderId = ACCOUNT_ID;

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result.data.user).toBeNull();
    expect(isEmailAlreadyRegistered(result.error)).toBe(true);
    expect(result.error).toMatchObject({ code: "email_exists", status: 422 });
    expect(mockRpc).toHaveBeenCalledWith("auth_user_for_email", {
      p_email: "parent@example.test",
    });
    expect(authWrites()).toEqual(["create", "delete", "lookup"]);
    expectLogged(
      "warn",
      `[auth-email] GoTrue failed a write to an address auth user ${ACCOUNT_ID} holds (code unexpected_failure, status 500: Error updating user); reporting the address as taken`,
    );
  });

  it("returns a failure unchanged when nobody holds the address", async () => {
    const weak = { data: { user: null }, error: { code: "weak_password" } };
    mockCreateUser.mockResolvedValue(weak);

    const result = await createAuthUserReplacingLeftover(admin, attributes);

    expect(result).toBe(weak);
    expect(authWrites()).toEqual(["create", "delete", "lookup"]);
  });

  it("throws rather than guess when the holder lookup fails", async () => {
    mockCreateUser.mockResolvedValue(generic);
    mockRpc.mockImplementation((fn: string) =>
      Promise.resolve(
        fn === "auth_user_for_email"
          ? { data: null, error: { message: "nope" } }
          : { data: null, error: null },
      ),
    );

    await expect(createAuthUserReplacingLeftover(admin, attributes)).rejects.toEqual({
      message: "nope",
    });
  });

  it("throws, and does not retry, rather than report a duplicate when the delete fails", async () => {
    mockCreateUser.mockResolvedValue(refused);
    mockRpc.mockResolvedValue({ data: null, error: { message: "nope" } });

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
    deletedId = LEFTOVER_ID;

    const result = await updateAuthUserReplacingLeftover(admin, ACCOUNT_ID, attributes);

    expect(result).toBe(updated);
    expect(mockRpc).toHaveBeenCalledWith("delete_leftover_auth_user", {
      p_email: "new@example.test",
    });
    expect(authWrites()).toEqual(["update", "delete", "update"]);
    // Both writes target the account moving, never the leftover.
    expect(mockUpdateUserById.mock.calls.map(([id]) => id)).toEqual([
      ACCOUNT_ID,
      ACCOUNT_ID,
    ]);
    expectLogged("warn", LEFTOVER_DELETED);
  });

  it("returns GoTrue's refusal unchanged when an account holds the new address", async () => {
    mockUpdateUserById.mockResolvedValue(refused);

    const result = await updateAuthUserReplacingLeftover(admin, ACCOUNT_ID, attributes);

    expect(result).toBe(refused);
    expect(mockUpdateUserById).toHaveBeenCalledTimes(1);
  });

  it("reports the new address as taken when a generic failure hid another account holding it", async () => {
    mockUpdateUserById.mockResolvedValue(generic);
    holderId = NEW_USER_ID;

    const result = await updateAuthUserReplacingLeftover(admin, ACCOUNT_ID, attributes);

    expect(isEmailAlreadyRegistered(result.error)).toBe(true);
    expect(mockUpdateUserById).toHaveBeenCalledTimes(1);
    expectLogged(
      "warn",
      `[auth-email] GoTrue failed a write to an address auth user ${NEW_USER_ID} holds`,
    );
  });

  it("does not count the account being moved as somebody else holding the address", async () => {
    mockUpdateUserById.mockResolvedValue(generic);
    holderId = ACCOUNT_ID;

    const result = await updateAuthUserReplacingLeftover(admin, ACCOUNT_ID, attributes);

    expect(result).toBe(generic);
  });

  it("looks nothing up for a write that moves no address", async () => {
    mockUpdateUserById.mockResolvedValue(refused);

    await updateAuthUserReplacingLeftover(admin, ACCOUNT_ID, { password: "x" });

    expect(mockRpc).not.toHaveBeenCalled();
  });
});
