import { test, expect } from "@playwright/test";

test.describe("Security Headers", () => {
  test("should include all security headers", async ({ request }) => {
    const response = await request.get("/");
    const headers = response.headers();

    expect(headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["referrer-policy"]).toBe("strict-origin");
    expect(headers["x-xss-protection"]).toBe("1; mode=block");
    expect(headers["strict-transport-security"]).toBe(
      "max-age=31536000; includeSubDomains"
    );
  });

  test("should include nonce-based CSP from proxy", async ({ request }) => {
    const response = await request.get("/");
    const csp = response.headers()["content-security-policy"];

    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src");
    expect(csp).toContain("style-src 'self' 'unsafe-inline'");
    expect(csp).toContain("frame-ancestors 'self'");
  });

  // The policy comes in two shapes. An anonymous visitor's public page may
  // come to load the Tag Manager container (consent can be given inside the
  // document), so it gets the open one; a token page never may, so it gets the
  // strict one. Neither request signs in, so these are the two shapes an
  // anonymous visitor meets.
  const directive = (csp: string, name: string) =>
    csp
      .split("; ")
      .find((entry) => entry.startsWith(`${name} `))
      ?.slice(name.length + 1) ?? "";

  // The directives `strict-dynamic` does not reach. In production the
  // container, and the Meta and Reddit libraries it and the app insert, are
  // admitted by `strict-dynamic` itself, so `script-src` names no vendor — which
  // makes it easy to read the policy as "the vendors need no hosts at all" and
  // tidy these away. They are where the tags actually send, frame and draw
  // from, and a host missing here stops that vendor's measurement silently,
  // and only in production.
  //
  // This list is the contract rather than a transcript of the policy: a host
  // that is needed and was never added fails here.
  test("gives an anonymous public page the open policy", async ({ request }) => {
    const response = await request.get("/");
    const csp = response.headers()["content-security-policy"];

    // The container's Custom JavaScript variables are evaluated.
    const scriptSrc = directive(csp, "script-src");
    expect(scriptSrc).toContain("'unsafe-eval'");
    expect(scriptSrc).toContain("'strict-dynamic'");

    // Each vendor's published pattern, as an exact token: a narrower host
    // standing in for one is how a tag's request gets blocked silently.
    const img = directive(csp, "img-src").split(" ");
    const connect = directive(csp, "connect-src").split(" ");
    const collectors = [
      "https://www.googletagmanager.com",
      "https://*.google-analytics.com",
      // GA4's collectors on Google's own domain, the bare analytics.google.com
      // among them — which *.analytics.google.com would not match — and
      // www.google.com.
      "https://*.google.com",
      "https://*.g.doubleclick.net",
      "https://www.googleadservices.com",
      "https://pagead2.googlesyndication.com",
      "https://td.doubleclick.net",
      // The analytics tag's audience sync, to the visitor's country's domain.
      "https://*.google.fi",
      // Meta's pixel: fbevents.js reports to /tr/ as an image and by fetch.
      "https://www.facebook.com",
      // Reddit's pixel: alb.reddit.com/rp.gif as an image, and a fetch.
      "https://*.reddit.com",
    ];
    for (const host of collectors) {
      expect(img).toContain(host);
      expect(connect).toContain(host);
    }

    // An Ads conversion, and Reddit's pixel library host.
    expect(connect).toContain("https://ad.doubleclick.net");
    expect(connect).toContain("https://*.redditstatic.com");
    expect(directive(csp, "style-src").split(" ")).toContain("https://*.redditstatic.com");

    // Meta's hosted Conversions API for the live pixel, which the pixel posts
    // a copy of every event to: the two exact hosts, never a wildcard at any
    // depth of the public clouds they sit on.
    expect(connect).toContain("https://od-18c216b54e2045bdbb2d2f70bc4834b0.ecs.us-east-2.on.aws");
    expect(connect).toContain("https://snofje0za8n8.cloud.run");
    expect(
      connect.filter((s) => s.includes("*") && /(on\.aws|cloud\.run)$/.test(s)),
    ).toEqual([]);

    // Nothing in the app's own markup is a frame, which is what makes this the
    // directive easiest to forget: a conversion linker, a remarketing tag and
    // Meta's pixel, for an event too long for an image address, each work by
    // injecting one.
    for (const host of [
      "https://www.googletagmanager.com",
      "https://td.doubleclick.net",
      "https://www.facebook.com",
    ]) {
      expect(directive(csp, "frame-src")).toContain(host);
    }

    // Tag Manager's Preview mode.
    expect(directive(csp, "style-src")).toContain("https://tagmanager.google.com");
    expect(directive(csp, "style-src")).toContain("https://fonts.googleapis.com");
    expect(directive(csp, "img-src")).toContain("https://ssl.gstatic.com");
    expect(directive(csp, "font-src")).toContain("https://fonts.gstatic.com");
  });

  // The request fixture sends no `Sec-Fetch-Dest`, which the proxy treats as a
  // document, as the test above relies on. A browser's `fetch()` sends `empty`,
  // and a policy governs only the document it arrives with, so the same page
  // fetched by the router gets the strict policy.
  test("gives the same public page, fetched, the strict policy", async ({ request }) => {
    const response = await request.get("/en", { headers: { "Sec-Fetch-Dest": "empty" } });
    const csp = response.headers()["content-security-policy"];

    expect(directive(csp, "script-src")).toContain("'strict-dynamic'");
    expect(directive(csp, "script-src")).not.toContain("'unsafe-eval'");
    expect(csp).not.toContain("googletagmanager");
    expect(csp).not.toContain(".google.");
  });

  // A page whose address carries a token would hand it to an ad platform, so
  // nothing ad-related may load there — and the policy is what makes that
  // true whatever script finds its way onto the page.
  test("gives an anonymous token page the strict policy", async ({ request }) => {
    const response = await request.get("/en/reset-pin?token=x");
    const csp = response.headers()["content-security-policy"];

    expect(directive(csp, "script-src")).toContain("'strict-dynamic'");
    expect(directive(csp, "script-src")).not.toContain("'unsafe-eval'");
    for (const fragment of [
      "googletagmanager",
      "tagmanager.google",
      "google-analytics",
      "analytics.google",
      "googleadservices",
      "doubleclick",
      "googlesyndication",
      // *.google.com and every country's *.google.<tld>.
      ".google.",
      "gstatic",
      "fonts.googleapis",
      "facebook",
      "reddit",
      // Meta's hosted Conversions API.
      "on.aws",
      "cloud.run",
    ]) {
      expect(csp).not.toContain(fragment);
    }
  });

  // A nonce repeated across requests is one an attacker can read off one page
  // and reuse in a script injected into the next, so the policy is only as good
  // as this difference.
  // Both shapes, since each is built on its own branch.
  for (const path of ["/", "/en/reset-pin?token=x"]) {
    test(`each request to ${path} should receive a unique CSP nonce`, async ({
      request,
    }) => {
      const nonceOf = async () => {
        const response = await request.get(path);
        const csp = response.headers()["content-security-policy"] ?? "";
        return /'nonce-([^']+)'/.exec(csp)?.[1];
      };

      const first = await nonceOf();
      const second = await nonceOf();

      expect(first).toBeTruthy();
      expect(second).toBeTruthy();
      expect(first).not.toBe(second);
    });
  }
  // The public folder's video: served from the build's own origin, cacheable
  // for a year because a changed file always ships under a new versioned name,
  // and never handled by the proxy — which would both locale-redirect it and,
  // for a signed-in requester near token expiry, put a session cookie on a
  // response a shared cache is allowed to keep. No proxy means no CSP header,
  // which is how the response shows the proxy never ran.
  test("serves /media/ immutable and outside the proxy", async ({ request }) => {
    const response = await request.get("/media/hero-calm-wide-v1.mp4", { maxRedirects: 0 });
    const headers = response.headers();

    expect(response.status()).toBe(200);
    expect(headers["content-type"]).toBe("video/mp4");
    expect(headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(headers["set-cookie"]).toBeUndefined();
    expect(headers["content-security-policy"]).toBeUndefined();
  });
});
