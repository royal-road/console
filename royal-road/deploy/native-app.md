# Native app sign-in

The native app, in the `royal-road/console-app` repository, signs the user in
at Dex itself and sends the ID token to the bridge in an `Authorization: Bearer`
header. It needs two changes: a Dex client for the app, and a bridge variable
that accepts its tokens. [`console-deployment-patch.yaml`](console-deployment-patch.yaml)
already sets the variable, so adding the client to Dex is what turns sign-in
on. Without both changes the app
reaches the console and then says that the console does not accept app sign-in
yet.

1. **Dex: a client for the app, trusted by the console's client.**

   ```yaml
   staticClients:
     - id: <console-client-id> # the client the console already uses, otherwise unchanged
       trustedPeers:
         - console-native
     - id: console-native
       name: Console native app
       secretEnv: CONSOLE_NATIVE_CLIENT_SECRET
       redirectURIs:
         - com.royalroad.console://signed-in
   ```

   The client id and the redirect URI are constants of the app
   (the app's `ARCHITECTURE.md`, Sign-in). `trustedPeers` lets the
   app request the scope `audience:server:client_id:<console-client-id>`. Dex
   then puts the console's client id into the token's `aud` and names the app in
   `azp`. kube-apiserver requires that `aud` contains the client id it is
   configured with, and accepts the token with the second entry (verified in a
   local stand-in, see [`CHANGELOG.md`](../CHANGELOG.md#native-app-bearer-authentication)).
   The app also requests `offline_access` and refreshes the ID token
   itself. Dex rotates the refresh token on each use, and keeps one refresh
   token per user for each client. So when a user signs in to the app on a
   second device, the first device's next refresh fails and signs it out.

   Set `CONSOLE_NATIVE_CLIENT_SECRET` in Dex's environment to the client's
   secret. Dex reads it through `secretEnv`, and `secret: <value>` in its place
   also works. Put the same value into the app's `client-secret.json` before
   you package the app (the app's `README.md`, Commands). The app sends the
   secret on the code exchange and on every refresh, and keeps PKCE, because
   anyone with the package can read the secret. Every Dex the app signs in at
   must hold the same secret, because a package carries one.

   To rotate the secret, change it in Dex and ship a package with the new
   value. Dex then refuses the next refresh of each app that carries the old
   secret, which signs that session out. Sign-in in that app fails until the
   user installs a package with the new secret.

2. **Console Deployment: accept the app's tokens.** Set
   `BRIDGE_USER_AUTH_OIDC_BEARER_AUTHORIZED_PARTIES=console-native` (flag
   `--user-auth-oidc-bearer-authorized-parties`, OIDC only).
   [`console-deployment-patch.yaml`](console-deployment-patch.yaml) sets it.
   The bridge then authenticates a request whose `Authorization` header
   carries an ID token that verifies as a session's token does and whose `azp`
   is in this list. Such a request skips the CSRF check and reads no cookie,
   because a browser never attaches a bearer token on its own. From the moment
   the variable is set, a request whose bearer token the bridge rejects gets
   401, even when it also carries a session cookie. The app can sign in only
   once Dex has the client from step 1, because Dex issues no token with
   `azp: console-native` before then. With the variable unset the bridge
   behaves as before.

The app needs to reach the console and the Dex issuer from the device. It
finds the issuer by itself: `auth/login` redirects to Dex with the console's
client id, and the app reads Dex's discovery document from there.

Production checks after turning it on:

- The app's sign-in page is Dex's, and after it the app shows the cluster.
- A user with `view` in one namespace sees that namespace and gets the API
  server's refusal elsewhere, as in the web console.
- `kubectl` and the web console still sign in as before.

This was verified in a local stand-in with a real Dex and kube-apiserver, not
in production. [`CHANGELOG.md`](../CHANGELOG.md#native-app-bearer-authentication)
lists what was checked. Not verified: kube-apiserver on an
`AuthenticationConfiguration`, the bridge in-cluster, packaged apps on macOS
and Android, and production's Dex.

Rollback: remove the bridge's variable. In Dex, remove the `console-native`
client and its secret's variable, and remove `console-native` from the
`trustedPeers` of `<console-client-id>`. The app then shows its "does not
accept app sign-in" notice again.
