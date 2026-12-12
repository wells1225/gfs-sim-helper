# OpenAI Sign in with ChatGPT DevKit

Pinned [upstream source](https://github.com/openai/sign-in-with-chatgpt-devkit/tree/0a36fefeb913055c8c7a1a29b63d82b96b2e841a).
The local SDK is a private npm workspace. To reproduce the unmodified runtime archive from that checkout, run

```sh
npm ci --ignore-scripts --workspace @siwc/local --include-workspace-root
npm run build --workspace @siwc/local
cd packages/local
npm pack
```

Copy the archive and root license here, and place the unchanged
`examples/paste-perfect/electron/credential-encryption.ts` at
`src/main/assist/credential-encryption.ts`. The sign-in button in
`src/renderer/assist` comes from upstream `assets/readme`. OpenAI branding remains
subject to its brand guidelines. The SDK and adapter are for noncommercial use.
Electron packages the SDK as a production dependency with its license and notices.

Only the main process uses this runtime. It handles system-browser authorization,
a random loopback port, per-installation registration, OS-protected local storage,
model discovery and completed Responses. No CLI, external service or developer API
key is required. Disconnect removes local credentials and attempts revocation.
The SDK retains registration and the account label for reconnecting.
