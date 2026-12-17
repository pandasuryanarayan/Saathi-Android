# Saathi

A compact, BYOK ("bring your own key") AI chat client for Android. You add your own
provider API keys and Saathi talks to those endpoints directly — there is no relay
server and no account. Conversations are stored only on the device.

Saathi is a from-scratch, self-contained implementation that reproduces the core
user-facing functionality of a multi-provider LLM client (provider management,
streaming chat, tree-structured conversations with editable/regenerable branches,
theming and multi-language UI) in a small, single-APK package.

---

## Features

**Providers (bring your own key)**
- OpenAI, Anthropic, Google Gemini, DeepSeek, Groq, OpenRouter, Qwen/DashScope, Ollama
- Custom endpoint with a selectable protocol (OpenAI-compatible, Anthropic, Google)
- Per-provider API key, base URL, and model list
- "Fetch models" pulls the live model list from the endpoint; models can also be
  chosen from sensible built-in defaults

**Chat**
- Streaming responses (Server-Sent Events), parsed incrementally
- Markdown rendering: headings, bold/italic, inline & fenced code (with copy),
  lists, tables, blockquotes, links
- Per-conversation system prompt, plus a global default system prompt
- Send, stop mid-stream, copy, edit, regenerate
- The model that produced each reply is shown on the message, next to the copy / regenerate actions
- Attach files: images are sent as vision input (correct multimodal format per provider),
  text/code files are inlined into the message. If a model can't accept what you sent, the
  provider returns an error for that message

**Tree-structured conversations**
- Editing or regenerating a message adds a *sibling* node rather than discarding the
  old one
- Navigate alternatives with the `‹ n/m ›` control on any message
- Every branch is preserved on disk

**Navigation**
- Bottom tab bar on phones: **Chat · Chats · Models · Settings**, with the provider
  detail and the export screen as pushed pages (system back works throughout)
- Chats are grouped Today / Yesterday / Earlier, with a version badge on branched chats

**Appearance** (kept to what matters)
- Theme: System / Light / Dark
- Accent colour
- Text size
- Modern, elevated UI: rounded surfaces, soft shadows, an accent-aware palette and a
  crisp inline-SVG icon set — no icon font, no image assets, so the APK stays small
- Animated launch splash: the logo is on screen from the first frame (so it hands over
  cleanly from the launcher icon), the ring draws slowly around it, the name rises, and
  it holds for about 2.6 s before cross-fading to the chat — pure CSS, no extra assets
- The launch window uses the splash's own background colour, so there is no black gap
  while the WebView starts up

**Language**
- Follows the phone's system language by default
- Standalone options for 13 Indian languages: Assamese, Bengali, Gujarati, Hindi,
  Kannada, Malayalam, Marathi, Nepali, Odia, Punjabi, Sanskrit, Tamil, Telugu
  (plus English)

**Attachments**
- Paperclip button in the composer; the system file picker opens
- Images go as multimodal input: `image_url` (OpenAI-compatible), `image` base64 block
  (Anthropic), `inlineData` (Gemini)
- Text and code files are inlined into the message as a fenced block, so they work with
  every text model
- A hint warns when the selected model isn't a known vision model, but the request is
  always sent — the provider decides
- Only images and text files are accepted; anything else is refused with a message

**Data**
- Conversations and settings are stored as local JSON in app-private storage
- Clear all chats
- Share a conversation as text
- Export chats: open **Export chats** from the drawer, tick the conversations you want
  from a checklist, and share them as a single JSON file (schema version, timestamps,
  model, messages and attachment metadata)
- Both the drawer list and the export checklist load 10 chats at a time with a
  **Load more** control, so long histories stay quick to render

---

## Deliberate omissions (as requested)

- **No "Info" section at all** — no About page, no version string, no links, no
  rating/update/analytics surfaces. Settings ends with a single line:
  **"Made by Suryanarayan Panda"**.
- **No proxy settings.**
- **Appearance trimmed** to theme, accent colour and text size.

---

## Build

Requirements: JDK 17, Android SDK (platform 34, build-tools 34.0.0), Gradle 8.7.

```bash
# point Gradle at your SDK
echo "sdk.dir=/path/to/Android/sdk" > local.properties

# build a signed release APK
gradle :app:assembleRelease        # or ./gradlew :app:assembleRelease
# output: app/build/outputs/apk/release/app-release.apk
```

The release build is signed with the bundled throwaway keystore
(`keystore/saathi.jks`, alias `saathi`, password `saathi123`). Replace it with your
own before distributing.

You can also just open the project folder in Android Studio and press Run.

`local.properties` is intentionally not committed — create it for your machine.

---

## Continuous integration

`.github/workflows/build.yml` runs on every push to `main` (and on demand): it installs
JDK 17 + the Android SDK, runs the Node test suite, builds the release APK with Gradle,
uploads it as a workflow artifact, and publishes it to the rolling **latest** release.

Download the current build:

```
https://github.com/pandasuryanarayan/Saathi-Android/releases/latest/download/Saathi.apk
```

## Project structure

```
app/src/main/
  AndroidManifest.xml            # single activity, INTERNET permission
  java/com/saathi/app/
    MainActivity.kt              # WebView host + back-button routing
    Bridge.kt                    # JS <-> native bridge (locale, storage, clipboard, share)
    HttpEngine.kt                # generic HTTP + line-by-line SSE streaming
  assets/
    index.html                   # UI shell
    css/style.css                # theming, layout
    js/app.js                    # app core: state, rendering, settings, streaming
    js/tree.js                   # conversation-tree logic (branching)
    js/providers.js              # provider catalogue, request builders, SSE parsers
    js/markdown.js               # dependency-free Markdown renderer
    js/icons.js                  # inline SVG icon set (no font, no image files)
    js/i18n.js                   # string store + lookup
    js/i18n-data.js              # the 13 Indian-language string tables
  res/                           # theme, launcher icons
.github/workflows/build.yml      # CI: test, build, publish the APK
package.json                     # dev-only (jsdom) for the test suite
tests/                           # Node test suites (see below)
```

### How it fits together

The UI is a web layer inside a WebView; native code provides only what the web layer
cannot do itself. Chat requests are built in `providers.js` and handed to
`HttpEngine.kt`, which streams the raw response body back into the page one line at a
time through `window.__saathiHttpChunk`. Provider-specific SSE framing is decoded in
`providers.js`. This keeps every provider detail in one editable place and keeps the
native surface tiny (a ~674 KB APK).

---

## Tests

The logic is covered by three Node test suites under `tests/` (they need `jsdom`,
installed via `npm install jsdom`):

```bash
node tests/test_logic.js   # request building, SSE parsing, markdown, i18n, attachments (39 checks)
node tests/test_tree.js    # conversation branching (14 checks)
node tests/test_ui.js      # shell, chat, stream, branch, prefs, navigation (56 checks)
node tests/test_attach.js  # file attach -> read -> send payload -> render (10 checks)
node tests/test_export.js  # chats paging, export checklist, JSON payload (28 checks)
```

---

## Scope note

Saathi focuses on the chat experience. Agora's heavier subsystems — on-device GGUF
inference via llama.cpp, the proot/Alpine sandbox, MCP servers, remote shell and
scheduled automation — are not part of this compact build; they require large native
components and are out of scope for a small single APK.

## Licence

Provided as-is for personal use.
