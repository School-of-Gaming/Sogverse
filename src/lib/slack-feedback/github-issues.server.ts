import "server-only";
import { createPrivateKey, sign } from "node:crypto";
import { z } from "zod";

/**
 * Filing a GitHub issue in Sogverse's own repository, as the School of Gaming
 * GitHub App.
 *
 * A GitHub App acts in two steps: a JWT signed with the app's private key
 * (RS256) proves the app, and is exchanged for an installation token, which acts
 * on the repositories the app is installed on with the permissions it was
 * granted. The token lasts an hour; filing is rare, so each filing mints its own
 * rather than caching one.
 *
 * One app serves staging and production alike, so the three variables have no
 * `_PRODUCTION` twin. Setting it up is in this directory's `CLAUDE.md`.
 */

const GITHUB_API_BASE = "https://api.github.com";

/** The repository feedback is filed in. Public: everything filed is readable by anyone. */
export const FEEDBACK_REPOSITORY = "School-of-Gaming/Sogverse";

/**
 * The JWT's lifetime. GitHub refuses one that lives longer than ten minutes, and
 * its issue time is set a minute back to allow for the two clocks drifting.
 */
const JWT_BACKDATE_SECONDS = 60;
const JWT_LIFETIME_SECONDS = 9 * 60;

/** GitHub answered with something other than success. */
export class GitHubApiError extends Error {
  constructor(
    readonly status: number,
    detail: string,
  ) {
    super(`GitHub API ${status}: ${detail}`);
    this.name = "GitHubApiError";
  }
}

interface GitHubAppConfig {
  appId: string;
  installationId: string;
  privateKey: string;
}

/**
 * The app's three settings. Vercel stores a multi-line value with its newlines
 * escaped, so a `\n` in the key is read as the newline it stands for. A missing
 * one throws: this environment has no app to file with.
 */
function gitHubAppConfig(): GitHubAppConfig {
  const appId = process.env.GITHUB_APP_ID;
  const installationId = process.env.GITHUB_APP_INSTALLATION_ID;
  const privateKey = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!appId || !installationId || !privateKey) {
    throw new Error(
      "The GitHub App is not configured: GITHUB_APP_ID, GITHUB_APP_INSTALLATION_ID and GITHUB_APP_PRIVATE_KEY are all needed",
    );
  }
  return { appId, installationId, privateKey: privateKey.replace(/\\n/g, "\n") };
}

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

/** The app's JWT: RS256 over the app id, issued a minute ago, nine minutes to live. */
export function signGitHubAppJwt(
  appId: string,
  privateKeyPem: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): string {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iat: nowSeconds - JWT_BACKDATE_SECONDS,
      exp: nowSeconds + JWT_LIFETIME_SECONDS,
      iss: appId,
    }),
  );
  const signingInput = `${header}.${payload}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput), createPrivateKey(privateKeyPem));
  return `${signingInput}.${signature.toString("base64url")}`;
}

const errorBody = z.object({ message: z.string() });

/** POST to GitHub's REST API with a bearer, answering the parsed body of a success. */
async function gitHubPost(path: string, bearer: string, body: unknown): Promise<unknown> {
  const response = await fetch(`${GITHUB_API_BASE}${path}`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${bearer}`,
      "Content-Type": "application/json",
      "User-Agent": "Sogverse",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify(body),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = errorBody.safeParse(payload);
    throw new GitHubApiError(response.status, parsed.success ? parsed.data.message : "no message");
  }
  return payload;
}

const installationToken = z.object({ token: z.string().min(1) });
const createdIssue = z.object({ number: z.number().int(), html_url: z.string().url() });

/** What an issue is filed with. */
export interface GitHubIssueDraft {
  title: string;
  body: string;
  labels: string[];
}

/** An issue as filed: its number and its page. */
export interface FiledGitHubIssue {
  number: number;
  url: string;
}

/** File an issue in the feedback repository, as the app. */
export async function fileGitHubIssue(issue: GitHubIssueDraft): Promise<FiledGitHubIssue> {
  const config = gitHubAppConfig();
  const jwt = signGitHubAppJwt(config.appId, config.privateKey);
  const { token } = installationToken.parse(
    await gitHubPost(
      `/app/installations/${encodeURIComponent(config.installationId)}/access_tokens`,
      jwt,
      {},
    ),
  );
  const filed = createdIssue.parse(
    await gitHubPost(`/repos/${FEEDBACK_REPOSITORY}/issues`, token, issue),
  );
  return { number: filed.number, url: filed.html_url };
}
