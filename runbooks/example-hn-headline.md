---
id: example-hn-headline
title: Example — Hacker News headline + curl
surface: browser
start_url: https://news.ycombinator.com/
duration: "~30s"
---

## Step 1 — Land on Hacker News
Call step_marker for this step. Wait briefly for the page to settle so the audience sees it load.

```say
We're on Hacker News, the front page of tech news. Let me show you what the top story is right now.
```

## Step 2 — Read the top headline
Use browser_eval to grab the text of the top story. HN's DOM is stable:

```
document.querySelector('.titleline a')?.innerText
```

(The first `.titleline` is always the top story.) Call narrate with a short paraphrase of the headline (one sentence). Do not invent — only use the text the page actually returned.

```say
That's the lead story on the HN front page right now. Now I want to show the same URL from a totally different angle — as a script sees it, before any rendering.
```

## Step 3 — Switch to the terminal surface
Call switch_surface with `{"surface":"terminal"}`. Pause a beat so the audience registers the surface change.

## Step 4 — curl the same URL
Call step_marker. Use terminal_run with the command `curl -s https://news.ycombinator.com | head -n 40`. Wait for the output to land.

```say
Same URL — completely different surface. No JavaScript, no CSS, no images. Just the raw HTML the server sent. That's what every scraper, search-engine crawler, and HTTP client sees.
```

Call end_demo with a one-sentence summary of what the audience just watched.
