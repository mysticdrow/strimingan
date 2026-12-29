# Strimingan

Find something worth watching on the streaming services you already pay for. Strimingan runs on your own computer and opens in the browser.

- **Browse by your services**, genre (including genres to leave out), year, country, IMDb score and number of votes.
- **Open a title** for its description, trailer and what critics wrote.
- **Rate from 0 to 10** and keep lists, stored as plain files on your computer.
- **Ask the assistant**, which knows your ratings, searches the live catalogue and builds lists. It is optional and uses your own ChatGPT plan.

The interface is in English, German, Spanish, French, Italian, Polish, Portuguese (Brazil), Russian, Ukrainian, Japanese and Korean: use the globe at the top. Most translations have not been reviewed by a native speaker yet, so corrections are welcome. To add a language, translate [`shared/locales/en.ts`](shared/locales/en.ts) and list it in [`shared/i18n.ts`](shared/i18n.ts). Pick your country and services on the first start.

> [!IMPORTANT]
> This is an unofficial, non-commercial project, not affiliated with JustWatch, IMDb, OpenAI or any streaming service. The catalogue comes from an endpoint JustWatch uses for its own website. It is not an official API: it may change or stop working, and JustWatch's [terms](https://support.justwatch.com/article/just-watchs-terms-of-use) restrict automated access. Read [Data sources](#data-sources), use it for yourself only, and do not build a public or paid service on it.

## Install

You need [Node.js](https://nodejs.org) 22.18 or newer. Get the code with `git clone https://github.com/mysticdrow/strimingan.git`, or with **Code → Download ZIP** on this page.

### Linux with systemd

```bash
npm ci
npm run build
./scripts/install.sh
```

This adds **Strimingan** to the application menu and serves it at http://127.0.0.1:4777. systemd starts the server on the first visit and it exits after 10 idle minutes. After updating the code, run the same commands again. To remove the app but keep your ratings, run `./scripts/install.sh uninstall`.

### Windows, macOS and other systems

There is no installer here yet, and these systems have not been tried by hand. In the project folder run these one at a time (on Windows in Command Prompt, because PowerShell may block `npm`):

```bash
npm ci
npm run build
npm start
```

Then open http://127.0.0.1:4777. Keep the window open while you use the app and close it to stop. Next time only `npm start` is needed.

### With an AI assistant

An assistant that can run commands on your computer, such as Codex or Claude Code, can do this for you. Give it the address of this page and ask:

> Install this app for me by following the README. Check that Node.js is 22.18 or newer first. When http://127.0.0.1:4777 answers with status 200, add a shortcut that starts the app and opens that address.

## Where your files are

| Path | Contents |
| --- | --- |
| `<Documents>/Strimingan/ratings.csv` | your ratings and notes |
| `<Documents>/Strimingan/lists.json` | your lists and the assistant's |
| `<Documents>/Strimingan/taste.md` | taste notes, read and updated by the assistant |
| `~/.config/strimingan/` | settings, chats (`chats/`) and the ChatGPT session; keep it private |
| `~/.cache/strimingan/` | which titles have a trailer; safe to delete |

`~` is your home folder, on Windows `C:\Users\<name>`. The files may be edited by hand. The app re-reads them when they change, and refuses to overwrite one it cannot parse.

## Data sources

- **Catalogue, availability, IMDb scores, posters:** JustWatch's GraphQL endpoint, unofficial and without a key. All of it is in `server/justwatch.ts`.
- **Critics' opinions:** the reception section of the Wikipedia article in your language and in English ([CC BY-SA](https://creativecommons.org/licenses/by-sa/4.0/)), found through the IMDb id in Wikidata.
- **Trailers:** TMDB when a key is set, then the free [KinoCheck API](https://api.kinocheck.com) (1000 requests a day), looked up by IMDb id for every card on screen. Only when a title is opened and neither knows a trailer, YouTube's internal search endpoint, which is unofficial too. Never call that one for whole pages: YouTube blocks the address for a while after some 100 quick searches.
- **Viewer reviews:** TMDB, only with your own free API key (Settings). They are shown on the title page and never sent to the assistant, because TMDB does not allow its content in AI applications. This product uses the TMDB API but is not endorsed or certified by TMDB.
- **Assistant:** [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) for open-source and locally hosted apps, then the Responses API with `store: false`.

## Privacy

There is no account, tracking or server of ours. The app contacts the services above directly from your computer. If you use the assistant, each message sends the chat, your ratings, notes and the results of its searches to OpenAI.

The server listens on 127.0.0.1 only and checks the `Host` and `Origin` headers, so other websites cannot reach it. It has no login of its own: opening it to a network needs one first.

## Development

```bash
npm start          # server on port 4777, stop the installed socket first or set STRIMINGAN_PORT
npm run dev        # Vite with hot reload on port 5173, proxies the API to port 4777
npm test           # includes sign-in and assistant tests against stand-ins for OpenAI
npm run typecheck
```

The server has no runtime dependencies; Node runs its TypeScript directly. The assistant's tools are in `server/tools.ts`. Without a choice in the app it uses the first model OpenAI lists for the plan, at that model's default reasoning effort.

## License

[MIT](LICENSE). It covers this code, not the data or images the services return.
