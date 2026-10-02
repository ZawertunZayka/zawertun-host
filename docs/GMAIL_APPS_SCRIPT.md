# Gmail sender bridge for email verification

Use this when Google doesn't offer an App Password. The Apps Script sends mail as the Gmail account that authorizes and deploys it. It does not expose Gmail inbox access. Consumer Gmail Apps Script sending quota is currently 100 recipients per day; Google may change quotas.

## Create and deploy the bridge

1. Sign in to `bszawertun@gmail.com`, then open [script.google.com](https://script.google.com/) and create a new standalone project named `Zawertun Host Mail Bridge`.
2. Replace the editor's `Code.gs` with `scripts/google-mail-bridge/Code.gs` from this project. In **Project Settings**, show the script manifest, then replace `appsscript.json` with `scripts/google-mail-bridge/appsscript.json`.
3. The backend secret is generated and stored on the server already. In Apps Script **Project Settings → Script Properties**, add property `ZAWERTUN_BRIDGE_SECRET` with the value I supplied to you. Do not share it with anyone else.

4. In Apps Script choose **Deploy → New deployment → Web app**. Set **Execute as** to your account and access to **Anyone** (including unauthenticated requests, if that option is shown). Authorize the requested send-mail permission as the Gmail owner. Copy the deployed URL ending in `/exec`.
5. Send me only the deployed `/exec` URL. I will add it to `/opt/zawertun-host/.env` as `GMAIL_BRIDGE_URL`. The shared secret is already stored there; don't send it again. Then set `EMAIL_VERIFICATION_REQUIRED=true` and restart the backend.
6. Restart only the backend:

   ```sh
   cd /opt/zawertun-host
   docker compose up -d --no-deps backend
   ```

The bridge accepts email content only with the shared secret, checks the sender quota, and does not log email bodies or the secret. Do not put the secret in a URL, browser, or chat. The Google account password is not used by this integration.

If Google Workspace policy does not permit anonymous web-app deployment, this bridge will not work with that account. Do not weaken account protection; use a mail provider that offers SMTP/API credentials instead.
