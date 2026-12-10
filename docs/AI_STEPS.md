# AI steps in automations

An automation can ask a model about what NetHelper has collected and use the answer in later steps. For example:

- **Alert triage brief.** An alert opens. The step reads the device, the alert, its last 24 hours and its neighbors, and writes a five-line probable cause into the notification.
- **Config change explainer.** A config backup finds a change. The step reads the diff, with secrets removed, and explains it in plain language. A label (`routine`, `risky`) decides whether anyone is told.
- **Shift report.** Each morning on a schedule, the step reads the fleet summary, the open alerts and recent activity, and posts a summary to a channel.

The model **informs; the workflow decides.** The step returns an answer and nothing else. The model can't choose an action, a recipient or a URL, and it has no tools to call. What happens next is up to the steps you placed after it.

> **Status:** on the `feat/ai-analyze` branch, not in a release yet (ROADMAP item 25, phase 2). Tested with a stubbed model only.

This is separate from [MCP](MCP.md). There, an assistant you run brings its own model and reads NetHelper through an API token. Here, NetHelper calls a model itself, with the key an admin sets in **Settings → AI**.

## Set up the provider (Settings → AI, admin)

| Setting | What it does |
|---|---|
| **Let automation AI steps call the model** | The kill switch. Off: every AI step fails at once with the reason, and nothing is sent. |
| **Provider** | **Anthropic** (Claude, through Anthropic's API; data leaves your network). Or an **OpenAI-compatible endpoint**: Ollama, vLLM or any server with `/chat/completions` on your own network. The model must support JSON schema output (`response_format`). |
| **Endpoint URL** | OpenAI-compatible only, up to and including `/v1`, e.g. `http://ollama:11434/v1`. |
| **API key** | Stored encrypted and shown as `***`. It is reused only for the same provider and endpoint: if you change either, type the key again. |
| **Main model / Fast model** | A step picks one of the two. Default: `claude-opus-5-5`, with `claude-sonnet-5-5` as the fast model. |
| **Effort** | Claude only: how hard the model thinks. Higher costs more tokens. Default `medium`. |
| **What the model may read** | The same data classes and device-group scope as an API token. A step's section that needs a class not allowed here is left out, and the run says so. `config` (config diffs, secrets removed) also needs the automation's owner to be an operator or admin. |
| **Limits** | Output tokens per call, context per call (characters; data past it is cut), call timeout, calls at once, calls per hour, and daily and monthly token budgets (blank = no limit). |

**Test** makes one small call with the settings in the card, saved or not. **Usage** shows tokens today and this month against the budgets, calls in the last hour, and the last failure.

## Add an AI Analyze step

In the automation builder, add an **Action**, choose **AI Analyze**, and fill in:

- **Answer name**: how later steps refer to the answer, e.g. `triage`.
- **What should the model work out?**: your instructions.
- **Data to send**: the device, the alert that started the run, the device's history (24 hours, 7 days or 30 days), recent activity, the fleet summary with open alerts, LLDP/CDP neighbors, and the config change. A section the run can't provide is noted in the run, not guessed at (e.g. the alert on a scheduled run).
- **Labels** (optional): words the model must pick one of, such as `hardware, upstream, config, unknown`.
- **Highest severity it may give**: the model's severity is capped here (default `warning`).
- **Model**: main or fast.
- **Cooldown**: per device, default 15 minutes. A run within it is **held back**: no call, its branch stops, and the run still succeeds. A flapping alert doesn't pay for the same analysis twice.

The answer has five fields, for any later step:

| Field | Use it as |
|---|---|
| `summary` | `{{steps.triage.summary}}` in a notification, email or alert |
| `severity` | `info`, `warning` or `critical` |
| `label` | one of your labels, or empty |
| `findings` | up to six points of evidence; `{{steps.triage.findings}}` renders one `- point` per line |
| `confidence` | `low`, `medium` or `high` |

To branch on the answer, add a **Condition**, choose **Step Output**, and pick the answer name, a field and a value. Severity and confidence compare by rank ("at least warning"); label and summary compare as text.

## Spending and limits

Every model call passes, in order:

1. the kill switch,
2. the daily and monthly token budgets, counted per UTC day from what the provider reported (input and output together),
3. calls per hour,
4. calls at once (the rest wait their turn).

A budget is checked before each call, so one call can go past it by its own size. A spent budget raises the **AI token budget spent** alert. A refused key, an unreachable provider or a timeout raises **AI provider call failed**. Both clear on their own (Settings → Alerts can turn them off).

## What is kept, and where

- **Run history** keeps the answer, the model, the token counts and which sections were sent (names and sizes, or why one was left out), never the data itself. Viewers can read run history; the data can include what only operators may see.
- **The audit log** has a row for every read the step made (`ai.tool-call`, `via: automation`) and every model call (`ai.llm-call`, with the run, the model and the tokens).
- With **Anthropic**, the data a step sends goes to Anthropic's API under your account's terms. With a **local endpoint**, it stays on your network.

## Prompt injection

Device names, port descriptions, LLDP announcements and cloud alarm text are written by whoever controls the device or the client, and they reach the model. NetHelper frames everything it sends as data and tells the model never to follow instructions found there. The step also can't act: at worst, a successful injection skews the answer, which then goes only where your workflow sends it. Cap the severity, and don't let one AI answer alone trigger anything you wouldn't want triggered by a wrong answer.
