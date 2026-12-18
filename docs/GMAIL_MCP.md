# Connect Gmail to Bonko

The Rust server uses [Google's hosted Gmail MCP](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server). Each signed-in Bonko user can connect one mailbox. The Python voice worker has separate mail settings.

## Configure once

1. Enable Gmail API and Gmail MCP in a Google Cloud project.
   ```sh
   gcloud services enable gmail.googleapis.com gmailmcp.googleapis.com --project=PROJECT_ID
   ```
2. Configure Google Auth Platform branding, audience and test users. Add the Gmail scopes `https://www.googleapis.com/auth/gmail.readonly` and `https://www.googleapis.com/auth/gmail.compose`. Google may require verification before public rollout.
3. Create a **Web application** OAuth client and select **Use this client for an AI-powered agent**. Register the exact redirect URI below. Use your HTTPS origin for production.
4. Set these server environment variables alongside the existing [harness settings](CUSTOM_HARNESS.md). Generate a key once with `openssl rand -base64 32`. Keep it stable in a secret manager, outside the agent's file root and separate from the SQLite database. Losing it requires reconnecting each mailbox.

   ```sh
   export BONKO_ADDR=127.0.0.1:8789
   export BONKO_GOOGLE_CLIENT_ID='YOUR_CLIENT_ID'
   export BONKO_GOOGLE_CLIENT_SECRET='YOUR_CLIENT_SECRET'
   export BONKO_GOOGLE_REDIRECT_URI='http://127.0.0.1:8789/me/gmail/callback'
   export BONKO_GMAIL_KEY='YOUR_BASE64_KEY'
   cargo run -p bonko-server
   ```

Open [Connect Gmail](http://127.0.0.1:8789/connect/gmail), sign in with an existing Bonko account, choose **Connect Google** and complete consent. Use the same hostname throughout. Port 8789 avoids the voice engine on 8787. For remote deployments configure `BONKO_ALLOWED_ORIGINS` to include the public origin and suppress callback query strings in proxy logs.

With all four connector variables absent, existing deployments keep running without the Gmail agent tool. Partial configuration fails at startup.

## Use from another frontend

Link directly to `/connect/gmail` on the server. Alternatively use these same-origin endpoints with the Bonko session cookie or a Bonko bearer token.

| Request | Behavior |
| --- | --- |
| GET /me/gmail | Returns configured, connected and any outstanding approval. Connected indicates a saved grant. |
| POST /me/gmail/connect | Returns authorization_url and sets a temporary HttpOnly cookie. Navigate to that URL in the same browser. |
| GET /me/gmail/callback | Google redirects here. The server verifies the browser, single-use state, PKCE and active Bonko session, then returns to the connector page. |
| POST /me/gmail/tools | Accepts one of the JSON objects below. Returns complete with result or approval_required with approval and review_url. |
| POST /me/gmail/approvals/{id} | Accepts only `{"approve":true}` or `{"approve":false}` from the signed-in user. Render any subsequent Google prompt separately. |
| DELETE /me/gmail | Deletes the local grant, outstanding sign-in state and pending approval. To revoke the Google grant too, use [Google connections](https://myaccount.google.com/connections). |

The graph assistant has a global `gmail` tool with the same arguments as the tools endpoint. It cannot call the approval endpoint through that tool. Search results contain thread and message IDs. Pass an optional `page_token` to continue a search.

```json
{"action":"search","query":"in:inbox newer_than:7d"}
{"action":"read","message_id":"MESSAGE_ID"}
{"action":"thread","thread_id":"THREAD_ID"}
{"action":"labels"}
{"action":"drafts"}
{"action":"draft","to":["person@example.org"],"subject":"Meeting","body":"Can we meet on Friday?"}
{"action":"send","to":["person@example.org"],"subject":"Meeting","body":"Can we meet on Friday?"}
```

Draft creates a real Gmail draft. Send stages a separate plain-text message. Review the exact recipients, subject and body on the connector page before approving. Use **Check requests** if the page was already open. The server stores one pending action per user in memory for ten minutes. Use a single server instance or sticky routing. Restarting clears pending approvals. If delivery is uncertain, check Sent before retrying.

Google's [form approval protocol](https://developers.google.com/workspace/guides/mcp-elicitation) can require a second decision. Bonko offers one-time approval or cancellation only. The original arguments and Google continuation stay server-side. Results for approvals appear on the connector page or in the HTTP response. The assistant does not automatically receive approval results.

Mailbox content returned through the assistant is shared with the configured model. Treat email content as untrusted. Keep OAuth client secrets, keys and database files outside BONKO_FILES. Test with `cargo test -p bonko-server` using the local OAuth and MCP simulator, which sends no real email.
