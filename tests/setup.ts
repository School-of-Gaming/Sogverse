import { afterAll, afterEach, vi } from "vitest";
import { installConsoleGuard, takeUnasserted } from "./helpers/console";

// Console output is asserted or it fails the test (tests/CLAUDE.md). This
// afterEach is registered before any file's own, so it runs after them and
// also sees what a file's teardown logged; the afterAll catches what is logged
// once the last test is over.
installConsoleGuard();
afterEach(() => {
  const unasserted = takeUnasserted();
  if (unasserted) throw new Error(unassertedMessage(unasserted, "this test"));
});
afterAll(() => {
  const unasserted = takeUnasserted();
  if (unasserted) throw new Error(unassertedMessage(unasserted, "this file, after its last test"));
});

function unassertedMessage(lines: string, when: string): string {
  return (
    `The console was written to during ${when}, and no expectLogged() asserted it:\n${lines}\n` +
    "A test that drives a path which logs on purpose asserts the line with expectLogged() " +
    "from tests/helpers/console.ts; any other output is a defect to fix at its cause."
  );
}

// jsdom implements no layout, so it ships no `ResizeObserver` at all — a
// component that measures itself throws on mount rather than measuring
// something wrong. An inert stand-in is the honest stub: every element in jsdom
// reports a zero box, so a real implementation would have nothing to report and
// a callback that never fires is exactly what these tests should see. The
// components that use one are written to render correctly before their first
// measurement (a sticky inset that starts at its unmeasured default, a scroll
// affordance that starts hidden), which is what makes that safe.
class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", InertResizeObserver);

// Mock Next.js router
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
  notFound: vi.fn(),
  redirect: vi.fn(),
}));

// The same mock for the app's own navigation module, which is what components
// import now that hrefs are locale-aware. Without it every test rendering a
// link would drag in next-intl's routing context and fail on the missing
// locale — the wrapped hooks read one, where `next/navigation`'s do not.
//
// `Link` renders a real anchor so the existing `getByRole("link")` queries and
// `toHaveAttribute("href")` assertions keep working: an href object is resolved
// the way the router resolves it, by filling the pathname's dynamic segments
// from `params` and appending `query`. The locale prefix is deliberately
// absent — a test asserting on `/shop/abc` is asserting about the route, not
// about which language the reader is in.
vi.mock("@/i18n/navigation", async () => {
  const { createElement } = await import("react");

  type Href =
    | string
    | {
        pathname: string;
        params?: Record<string, string | number>;
        query?: Record<string, string | number | boolean>;
      };

  function resolve(href: Href): string {
    if (typeof href === "string") return href;
    let pathname = href.pathname;
    for (const [key, value] of Object.entries(href.params ?? {})) {
      pathname = pathname.replace(`[${key}]`, String(value));
    }
    const query = Object.entries(href.query ?? {});
    if (query.length === 0) return pathname;
    const search = new URLSearchParams(
      query.map(([key, value]) => [key, String(value)]),
    );
    return `${pathname}?${search.toString()}`;
  }

  return {
    // The flags that steer the router (`scroll`, `prefetch`, `replace`,
    // `shallow`) are the real `Link`'s to consume and never reach its anchor,
    // so the stub drops them too: spread onto an `<a>`, React rejects a
    // boolean as an attribute. `locale` stays on the anchor, where a test
    // reads which language a link opens in.
    Link: ({
      href,
      scroll: _scroll,
      prefetch: _prefetch,
      replace: _replace,
      shallow: _shallow,
      ...props
    }: { href: Href } & Record<string, unknown>) =>
      // Props first, `href` last: React emits attributes in key order, and
      // the real `Link` puts `class` before `href` — a test asserting on
      // rendered HTML should not have to know which mock produced it.
      createElement("a", { ...props, href: resolve(href) }),
    usePathname: () => "/",
    useRouter: () => ({
      push: vi.fn(),
      replace: vi.fn(),
      refresh: vi.fn(),
      back: vi.fn(),
      forward: vi.fn(),
      prefetch: vi.fn(),
    }),
    redirect: vi.fn(),
    getPathname: ({ href }: { href: Href }) => resolve(href),
  };
});

// A missing message throws instead of rendering its key. next-intl's default
// only logs one and renders the key path, so a test handed too few namespace
// files would still pass while asserting on copy it never rendered. A test
// imports just the namespace files its tree reads (`src/i18n/CLAUDE.md`), and
// this is what proves the list complete. Only `MISSING_MESSAGE` is promoted;
// every other report keeps the default handling, a log. A test passing its own
// `onError` keeps it, and a nested provider inherits this one.
vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>();
  const { createElement } = await import("react");
  const { IntlErrorCode } = actual;

  function onError(error: InstanceType<typeof actual.IntlError>) {
    if (error.code === IntlErrorCode.MISSING_MESSAGE) throw error;
    console.error(error);
  }

  function NextIntlClientProvider(
    props: import("react").ComponentProps<typeof actual.NextIntlClientProvider>,
  ) {
    return createElement(actual.NextIntlClientProvider, { onError, ...props });
  }

  return { ...actual, NextIntlClientProvider };
});

// Mock Supabase client
vi.mock("@/lib/supabase/client", () => ({
  createClient: vi.fn(() => mockSupabaseClient),
  getClient: vi.fn(() => mockSupabaseClient),
}));

// Create a mock Supabase client
const mockSupabaseClient = {
  auth: {
    signInWithPassword: vi.fn(),
    signInWithOAuth: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    getSession: vi.fn(),
    getUser: vi.fn(),
    onAuthStateChange: vi.fn(() => ({
      data: { subscription: { unsubscribe: vi.fn() } },
    })),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    verifyOtp: vi.fn(),
  },
  from: vi.fn(() => ({
    select: vi.fn(() => ({
      eq: vi.fn(() => ({
        single: vi.fn(),
        order: vi.fn(() => ({
          limit: vi.fn(),
        })),
      })),
      order: vi.fn(),
      or: vi.fn(),
      contains: vi.fn(),
    })),
    insert: vi.fn(() => ({
      select: vi.fn(() => ({
        single: vi.fn(),
      })),
    })),
    update: vi.fn(() => ({
      eq: vi.fn(() => ({
        select: vi.fn(() => ({
          single: vi.fn(),
        })),
      })),
    })),
    delete: vi.fn(() => ({
      eq: vi.fn(),
    })),
  })),
  rpc: vi.fn(),
};

export { mockSupabaseClient };
