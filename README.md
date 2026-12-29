<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/logo-dark.svg">
  <img src="docs/logo-light.svg" width="440" alt="Strimingan">
</picture>

**Find films and series. Filter by platform, rating, genre and year.**<br>
Optional recommendation assistant that uses your own AI account.

[![test](https://github.com/mysticdrow/strimingan/actions/workflows/test.yml/badge.svg)](https://github.com/mysticdrow/strimingan/actions/workflows/test.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-d8232a)](LICENSE)
[![11 languages](https://img.shields.io/badge/languages-11-16292b)](#languages)

[AI assistant](#ai-assistant) · [Install](#install) · [Your files](#where-your-files-are) · [Data sources](#data-sources)

<img src="docs/demo.webp" width="880" alt="The catalogue is narrowed down to films on Netflix and HBO Max, then to science fiction, then to an IMDb score of 8 or more. 18 films remain.">

</div>

## What it does

- **Catalogue:** choose your country and streaming services. The app shows the films and series available there. Titles that cost extra are hidden by default.
- **Filters:** include or exclude genres. Filter by year, IMDb score, number of votes and country of production. Hide titles you have rated.
- **Title page:** description, cast, trailer, IMDb and Rotten Tomatoes scores, and the critical reception from Wikipedia.
- **Ratings and lists:** rate titles from 0 to 10, add notes, and create lists. They are stored in CSV and JSON files on your computer.
- **AI assistant:** ask for recommendations in your own words. It searches your catalogue and explains each choice.

The app runs on your computer and opens in the browser. It is free, without ads or tracking. The assistant may cost money, depending on [how you connect it](#connecting-the-assistant).

## AI assistant

Ask in your own words, and it searches your services, explains its choices and saves them as a list:

<img src="docs/assistant.webp" width="880" alt="The user asks for something like Arrival, but lighter. The assistant searches the catalogue and saves a list of five films, among them Project Hail Mary and WALL-E, with a reason for each.">

<sub>A real answer from GPT-6.3 Astra, based on sample ratings. Sped up.</sub>

The assistant can:

- search the catalogue of your services and the web, and read title details and critical reception
- use your ratings and notes, save ratings you give it, and keep notes about your taste
- create and update lists, with a reason for each title
- set the filters or open a title in the app

Everything else works without it.

> [!IMPORTANT]
> This is an unofficial, non-commercial project, not affiliated with JustWatch, IMDb, OpenAI, OpenRouter or any streaming service. The catalogue comes from an endpoint JustWatch uses for its own website. It is not an official API: it may change or stop working, and JustWatch's [terms](https://support.justwatch.com/article/just-watchs-terms-of-use) restrict automated access. Read [Data sources](#data-sources), use it for yourself only, and do not build a public or paid service on it.

## Install

### With an AI assistant

Send this to Codex, Claude Code or another assistant that can run commands on your computer:

```text
Install https://github.com/mysticdrow/strimingan on this computer by following its README.
Check first that Node.js is 22.18 or newer. The app is ready when http://127.0.0.1:4777
answers with status 200. If this is not Linux, also add a shortcut that starts the app
and opens that address.
```

### By hand

You need [Node.js](https://nodejs.org) 22.18 or newer. Get the code with `git clone https://github.com/mysticdrow/strimingan.git`, or with **Code → Download ZIP** on this page.

#### Linux with systemd

```bash
npm ci
npm run build
./scripts/install.sh
```

This adds **Strimingan** to the application menu and serves it at http://127.0.0.1:4777. systemd starts the server on the first visit and it exits after 10 idle minutes. After updating the code, run the same commands again. To remove the app but keep your ratings, run `./scripts/install.sh uninstall`.

#### Windows, macOS and other systems

There is no installer for these systems yet. The app passes its automated tests on Windows and macOS, but nobody has tried it there by hand. In the project folder, run these one at a time (on Windows in Command Prompt, because PowerShell may block `npm`):

```bash
npm ci
npm run build
npm start
```

Then open http://127.0.0.1:4777. Keep the window open while you use the app and close it to stop. Next time only `npm start` is needed.

## Connecting the assistant

Open **Assistant** in the app and choose a connection:

| Connection | What you pay | Models |
| --- | --- | --- |
| **Continue with ChatGPT** | nothing extra, it uses the limit of your ChatGPT plan | those in your plan |
| **OpenAI API key** | what you use, billed by OpenAI | OpenAI |
| **OpenRouter**, by signing in or with a key | what you use, billed by OpenRouter | Claude, Gemini, GPT and others, including free ones |

With a key or OpenRouter, one question may take several paid requests. Set a spending limit for the key; OpenRouter suggests $10 when you sign in. A Claude subscription cannot be used, because Anthropic [does not allow it](https://code.claude.com/docs/en/legal-and-compliance) in other apps.

The assistant sends your messages, ratings, notes and lists to the provider you choose. See [Privacy](#privacy).

> [!NOTE]
> The OpenAI API key and OpenRouter connections are new and have only been tested with simulated services. If something fails, please [open an issue](https://github.com/mysticdrow/strimingan/issues).

## Languages

English, German, Spanish, French, Italian, Polish, Portuguese (Brazil), Russian, Ukrainian, Japanese and Korean. Choose one with the globe icon. Most translations have not been reviewed by a native speaker yet, so corrections are welcome. To add a language, translate [`shared/locales/en.ts`](shared/locales/en.ts) and list it in [`shared/i18n.ts`](shared/i18n.ts).

## Where your files are

| Path | Contents |
| --- | --- |
| `<Documents>/Strimingan/ratings.csv` | your ratings and notes |
| `<Documents>/Strimingan/lists.json` | your lists and the assistant's |
| `<Documents>/Strimingan/taste.md` | taste notes, read and updated by the assistant |
| `~/.config/strimingan/` | settings, chats (`chats/`), and the ChatGPT session or API key; keep it private |
| `~/.cache/strimingan/` | which titles have a trailer; safe to delete |

`~` is your home folder, on Windows `C:\Users\<name>`. The files may be edited by hand. The app re-reads them when they change, and refuses to overwrite one it cannot parse.

## Data sources

- **Catalogue, availability, IMDb scores, posters:** JustWatch's GraphQL endpoint, unofficial and without a key. All of it is in `server/justwatch.ts`.
- **Critics' opinions:** the reception section of the Wikipedia article in your language and in English ([CC BY-SA](https://creativecommons.org/licenses/by-sa/4.0/)), found through the IMDb id in Wikidata.
- **Trailers:** TMDB when a key is set, then the free [KinoCheck API](https://api.kinocheck.com) (1000 requests a day), looked up by IMDb id for every card on screen. Only when a title is opened and neither knows a trailer, YouTube's internal search endpoint, which is unofficial too. Never call that one for whole pages: YouTube blocks the address for a while after some 100 quick searches.
- **Viewer reviews:** TMDB, only with your own free API key (Settings). They are shown on the title page and never sent to the assistant, because TMDB does not allow its content in AI applications. This product uses the TMDB API but is not endorsed or certified by TMDB.
- **Assistant:** [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) for open-source and locally hosted apps, or your own API key, or [OpenRouter](https://openrouter.ai/docs/guides/overview/auth/oauth). All three use the Responses API with `store: false`.

## Privacy

The project has no server, accounts or tracking. The app contacts the services above directly from your computer. If you use the assistant, each message sends the chat, your ratings, notes and the results of its searches to OpenAI, or to OpenRouter and the company whose model you chose.

The server listens on 127.0.0.1 only and checks the `Host` and `Origin` headers, so other websites cannot reach it. It has no login of its own: opening it to a network needs one first.

## Development

```bash
npm start          # server on port 4777, stop the installed socket first or set STRIMINGAN_PORT
npm run dev        # Vite with hot reload on port 5173, proxies the API to port 4777
npm test           # includes sign-in and assistant tests against stand-ins for OpenAI and OpenRouter
npm run typecheck
```

The server has no runtime dependencies; Node runs its TypeScript directly. The assistant's tools are in `server/tools.ts`, its connections in `server/connection.ts`. Until you choose a model, it uses the first one OpenAI lists for the ChatGPT plan, or with a key the newest GPT "Sol", OpenAI's mid-priced line.

## License

[MIT](LICENSE). It covers this code, not the data or images the services return.
