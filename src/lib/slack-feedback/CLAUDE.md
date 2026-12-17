# Slack feedback

`/feedback-sogverse` in the team's Sogverse Slack channel opens a form; its submission becomes a
GitHub issue in `School-of-Gaming/Sogverse`, filed by a GitHub App, and the channel sees the
whole of it with the link. Who may run it and how the Slack app answers is
`src/app/api/slack/`; this directory is the form, what a submission becomes, and the
GitHub App.

## The issue is public

The repository is public, so everything typed into the form is published. The details
field always carries the warning to leave out parents' and gamers' names, emails,
usernames and passwords and give their Sogverse ID instead, and the reporter's note after
filing says to blur screenshots. Nothing is filtered or rewritten on the way: the text is
filed as typed.

## The form

- **One channel, hardcoded, for both apps.** Staging's and prod's commands share the
  channel; an issue filed through staging's (`/feedback-sogverse-staging`) carries the `staging
  test` label besides its category, and its issues are deleted by hand once checked.
- **The view remembers the command that opened it** in its `private_metadata`, which
  Slack signs with the rest of the payload, so the submission knows which label to add.
- **Picking a category redraws the form** so the details field asks that category's
  question. A redraw keeps what was typed and picked only in the input blocks whose
  `block_id` and element `action_id` it keeps, so those ids never change between draws:
  only a label and a placeholder do. The redraw sends no view hash: each one depends
  only on the category picked, so the last to arrive wins.
- **A category is a GitHub label**: `bug`, `issue`, `feature`, `idea`. The summary is the
  title, capped at GitHub's 256 characters by the input itself.

## After a submission

Every string is English, as everywhere in the Slack app. The issue's body is the details,
who first ran into it, and the credit under a rule — the linked
admin's name and "via Slack" — leaving out whatever is empty. The channel's message carries
the same, titled with the issue's link and naming the reporter without "via Slack", which
the channel makes plain; the reporter's ephemeral carries the link and the
screenshot advice. **A filing that fails tells the reporter alone**, giving back what they
wrote, and posts nothing in the channel; a post that fails after the issue was filed is
only logged, since the issue stands.

## The GitHub App

One app serves staging and production, so its three variables have no `_PRODUCTION`
twin. Each filing signs a JWT with the app's private key, exchanges it for an installation
token and files with that; nothing is cached between filings.

Setting it up, at github.com → the School-of-Gaming organisation → Settings → Developer
settings → GitHub Apps:

1. **Create the app** with no webhook (uncheck Active) and one repository permission:
   **Issues: Read and write**. Nothing else.
2. **Install it on `School-of-Gaming/Sogverse` only** ("Only select repositories"). The
   number at the end of the installation's settings URL is `GITHUB_APP_INSTALLATION_ID`.
3. The app's **App ID** is `GITHUB_APP_ID`. **Generate a private key**: the downloaded PEM
   is `GITHUB_APP_PRIVATE_KEY`. Stored on one line with its newlines written as `\n`, as
   Vercel keeps it, it is read back with real newlines.
4. **The labels exist in the repository**: `bug`, `issue`, `feature`, `idea` and `staging
   test`.
5. The three variables go on Vercel's **Preview** and **Production** alike, followed by a
   redeploy. Without them a submission is answered with the not-filed note.
