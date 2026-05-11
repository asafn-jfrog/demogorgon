---
id: example-auth-flow
title: Example — Wikipedia signup walkthrough
surface: browser
start_url: https://en.wikipedia.org/wiki/Special:CreateAccount
variables:
  username: "demo_user_2026"
duration: "~30s"
---

## Step 1 — Land on the signup page
Call step_marker for this step. Pause briefly so the audience can see the page.

```say
Today I'll walk through what the Wikipedia account signup looks like, just as a quick example of agent_humanoide driving a real browser.
```

## Step 2 — Fill the username
Find the username input (selector `input#wpName2`) and type the value `{{username}}` into it, slowly.

```say
Watch how the input fills out character by character — that's the human-pacing tool layer at work.
```

## Step 3 — Wrap up
Don't actually submit anything. Just narrate the wrap-up.

```say
That's the full demo. Two windows: this one for the audience, and the controller on my other screen for steering. End of demo.
```

Call end_demo with a one-sentence summary.
