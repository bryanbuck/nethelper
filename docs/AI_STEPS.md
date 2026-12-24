# AI steps in automations

An automation can ask a model about what NetHelper has collected and use the answer in later steps. For example:

- **Alert triage brief.** An alert opens. The step reads the device, the alert, its last 24 hours and its neighbors, and writes a five-line probable cause into the notification.
- **Config change explainer.** A config backup finds a change. The step reads the diff, with secrets removed, and explains it in plain language. A label (`routine`, `risky`) decides whether anyone is told.
- **Shift report.** Each morning on a schedule, the step reads the fleet summary, the open alerts and recent activity, and posts a summary to a channel.

- **Investigate an outage.** A device goes offline. An **AI Investigate** step lets the model look for itself: the device, its uplink, its neighbors, what changed just before. It then writes a report for the on-call channel.

There are two steps. **AI Analyze** makes one call over data you pick. **AI Investigate** lets the model read what it needs with NetHelper's read-only tools, within limits you set, and then report.

The model **informs; the workflow decides.** Either step returns an answer and nothing else. The model can't choose an action, a recipient or a URL. Investigate's tools only read what NetHelper has stored. What happens next is up to the steps you placed after it.

> **Status:** on the `feat/ai-analyze` branch, not in a release yet (ROADMAP item 25, phases 2 and 3). Checked in a browser with a stand-in model (2026-12-23), not with a real one yet.

This is separate from [MCP](MCP.md). There, an assistant you run brings its own model and reads NetHelper through an API token. Here, NetHelper calls a model itself, with the key an admin sets in **Settings → AI**.

## Set up the provider (Settings → AI, admin)

| Setting | What it does |
|---|---|
| **Let NetHelper call the model** | The kill switch. Off: every AI step fails at once with the reason, and nothing is sent. |
| **Provider** | **Anthropic** (Claude, through Anthropic's API; data leaves your network). Or an **OpenAI-compatible endpoint**: Ollama, vLLM or any server with `/chat/completions` on your own network. The model must support JSON schema output (`response_format`). |
| **Endpoint URL** | OpenAI-compatible only, up to and including `/v1`, e.g. `http://ollama:11434/v1`. |
| **API key** | Stored encrypted and shown as `***`. It is reused only for the same provider and endpoint: if you change either, type the key again. |
| **Main model / Fast model** | A step picks one of the two. Default: `claude-opus-5-6`, with `claude-sonnet-5-6` as the fast model. Claude Opus 5.6 needs your Anthropic organization to allow 30-day data retention; under zero data retention pick `claude-opus-5-5`. |
| **Effort** | Claude only: how hard the model thinks. Higher costs more tokens. Default `medium`. |
| **What the model may read** | The same data classes and device-group scope as an API token, without `metrics`, which no AI tool uses. A step's section that needs a class not allowed here is left out, and the run says so. `config` (config diffs, secrets removed) also needs the automation's owner to be an operator or admin. |
| **Hide addresses and usernames from the model** | On by default. MAC and IP addresses anywhere in what is sent, and usernames, client hostnames and port owners, go to the model as tokens (`MAC#1`, `IP#2`, `USER#1`, `HOST#1`; the same value is the same token throughout a run). A tool argument the model writes with a token is given the real value, and the answer gets the real values back before anything stores or shows it. The run line says how many were hidden. Not hidden: device names (watched devices and LLDP neighbors too), port labels, and names typed into free text (a port note, an alarm summary, your question). And in free text a version number shaped like an IPv4 address becomes a token too. Recommended for a cloud model; with a model on your own network you can turn it off. |
| **Limits** | Output tokens per call (16,000 to start with; Claude's thinking counts toward it), context per call (characters; data past it is cut), call timeout (300 seconds), calls at once, calls per hour, and daily and monthly token budgets (500,000 a day and 5,000,000 a month to start with; **No limit** turns one off). |
| **Fair shares** | Questions a day per person (20), AI steps a day per automation (50; a run over 30 devices is 30 steps), and the percentage of the budgets and hourly calls kept for automations (30), which the Ask panel can't use. |

**Test** makes one small call with the settings in the card, saved or not. **Usage** shows tokens today and this month against the budgets, calls in the last hour, which automations and people spent the most this month, and the last failure.

## Add an AI Analyze step

In the automation builder, add an **Action**, choose **AI Analyze**, and fill in:

- **Answer name**: how later steps refer to the answer, e.g. `triage`.
- **What should the model work out?**: your instructions.
- **Data to send**: the device, the alert that started the run, the device's history (24 hours, 7 days or 30 days), recent activity, the fleet summary with open alerts, service checks (the device's, or all of them on a run without a device) with their recent status changes, LLDP/CDP neighbors, and the config change. A section the run can't provide is noted in the run, not guessed at (e.g. the alert on a scheduled run).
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

## Add an AI Investigate step

Add an **Action** and choose **AI Investigate**. It takes the same answer name, prompt, labels, highest severity, model and cooldown as AI Analyze, but no list of data to send. Instead, the model gets:

- the run: the device, the alert or the config change that started it, by id;
- NetHelper's read-only tools, the same ones an [MCP](MCP.md) assistant gets (`get_device`, `device_history`, `device_neighbors`, `blast_radius`, `where_is`, `config_diff` and the rest), limited to what Settings → AI allows. Each tool call is checked and audited like an MCP call.

The model asks for tools, NetHelper runs them and hands back the results, and this repeats until the model has enough or a limit ends it:

| Limit | Default | What happens |
|---|---|---|
| **Rounds of tool calls** | 8 (1 to 20) | After the last round, the model is asked for its report. At most 6 tool calls per round. |
| **Token budget for the run** | 200,000 (20,000 to 2,000,000) | Input and output of every call. At 80% the model is asked for its report. |
| **Time limit** | 5 minutes (1 to 30) | At 80% the model is asked for its report; at 100% the step fails. |
| **Context per call** (Settings → AI) | 60,000 characters | Caps everything the tools return in one run. A result over 20,000 characters is cut. |

The answer is AI Analyze's five fields plus **`report`**: what the model checked and found, in a few paragraphs (`{{steps.probe.report}}`). Run history shows the report, why the investigation stopped, and which tools it used.

An investigation makes several model calls. Each one counts against the daily and monthly budgets and the calls per hour, which are checked again before every call. Turning AI steps off stops a running investigation before its next call. Cancelling the run stops it within a few seconds, and the step reads Cancelled.

## Branch on the answer

To branch on the answer, add a **Condition**, choose **Step Output**, and pick the answer name, a field and a value. Severity and confidence compare by rank ("at least warning"); label and summary compare as text.

## Ask a person before acting (User Approval)

An AI answer should not be the only thing between an alert and an action. Put a **User Approval** step in between. Add a **Condition** and choose **User Approval**:

- **What to ask**: the question, with placeholders. When a Carry Out Proposals step follows, the actions it would run are listed under the question by themselves. For example, `Restart the uplink on {{device.name}}? {{steps.probe.summary}}`.
- **Who may decide**: an operator or admin, or an admin only.
- **Wait up to**: 15 minutes to 7 days, 1 day by default.
- **Tell a channel** (optional): a Notification Channel gets the question with a link to the run.

The run stops at the step with the status **Waiting for approval**. Other branches of the workflow carry on. Operators and admins with NetHelper open see "Approval needed" in the status bar. In **Run History** the run shows the question with **Approve** and **Reject** buttons and an optional note. The green output is taken when someone approves, and the red one when they reject or nobody decides in time. The run goes on with the workflow as it was when it paused, even if someone edits it meanwhile. If the automation is disabled while it waits, the run fails instead. Cancelling a waiting run cancels its question. Each decision is in the audit log with who made it and their note. A decision made while Redis is down is kept, and the run goes on within about 10 minutes of Redis coming back.

> **Status:** on `feat/ai-analyze` with the AI steps (ROADMAP item 25, phase 4a). Checked in a browser on desktop and phone: approve, reject, expiry, cancel and a restart while waiting (2026-12-23).

## Let the model propose actions

An AI step can suggest a few things NetHelper could do next. Nothing runs until a person approves. Set **May propose** on the AI step and pick from:

- **Acknowledge an alert**: the alert that started the run, or another open alert by id.
- **Read a switch's connected devices now**: the same as Read now on the switch's Ports tab.
- **Back up a device's configuration now**.

The model proposes at most three, each with a target and a reason. A target outside the devices Settings → AI allows, a watched device, or an alert that is no longer open is left out, and Run History says why. Nothing in this list writes to a device or a cloud.

To act on them:

1. After the AI step, add a **User Approval**. Its question always lists the actions approving would carry out; `{{steps.<name>.proposals}}` puts them where you want them in the text.
2. On its green (approved) output, add an Action and choose **Carry Out Proposals (AI)**, naming the AI step. You can limit it to some of the actions.

NetHelper refuses to save a workflow where Carry Out Proposals can be reached any other way: on the red output, by a path around the approval, behind an approval before the AI step, or behind a disabled one. When it runs, it checks again that the automation's owner is still an operator or admin and that each target is still allowed. Each action is in the audit log with who approved it. To skip the approval when the model proposes nothing, branch on Step Output **Number of proposed actions** at least 1 first.

> **Status:** on `feat/ai-analyze` (ROADMAP item 25, phase 4b). Checked in a browser with a stand-in model and switch (2026-12-23), not with a real model yet.

## Ask about the network (the Ask panel)

The same model can also answer questions in the app. In Settings → AI, **Who may ask** picks who sees the Ask button (the sparkle icon in the app bar): no one, everyone, operators and admins (the default), or admins only. AI must be turned on.

Type a question, for example "Why did core-sw-1 go offline last night?" or "Where is the printer with MAC 00:11:22:33:44:55 plugged in?". On a device's page, the question is about that device unless you click its chip. The model looks things up with the same read-only tools an AI Investigate step uses, for up to 8 rounds and 3 minutes. While it works, the panel shows which tools it is calling. **Stop** ends it.

- It reads **as you**: with your role, within the data classes and devices Settings → AI allows. A viewer never gets configuration diffs, which need an operator.
- It changes nothing, and it can be wrong. The answer names what it could not check.
- With **Only devices in these groups** set in Settings → AI, the name of a device you are looking at outside those groups is not sent. An automation run keeps its device's and alert's name back the same way, unless a placeholder in the step's prompt (such as `{{device.name}}`) puts it there.
- Follow-up questions send the earlier questions and answers along (text only, the last 6). With **Hide addresses and usernames from the model** on, only those from the last hour and since NetHelper last started are sent, because the names in older answers could no longer be hidden. **Start over** clears them. The conversation is kept only in your browser tab. The server keeps an answer for an hour so the panel can fetch it if the live connection dropped.
- One question at a time per person. Each question counts against the same budgets, hourly cap and concurrency as the automation steps, minus the part kept for automations, and each person has a number of questions a day.
- The audit log has every tool call as you (`ai.tool-call`, `via: ask`) and one `ai.llm-call` row per question with its tokens. The question's text is not stored, only its length.

> **Status:** on `feat/ai-analyze` (ROADMAP item 25, phase 4c). Checked in a browser with a stand-in model (2026-12-23), not with a real one yet.

## Spending and limits

Every model call passes, in order (an AI Investigate step checks again before each of its calls):

1. the kill switch,
2. the daily and monthly token budgets, counted per UTC day from what the provider reported (input and output together),
3. the day's limit for this person (questions) or automation (AI steps), checked once at the start,
4. calls per hour,
5. AI steps at once (the rest wait their turn; an investigation holds its place until it finishes). The switch and the budgets are checked again when a waiting step's turn comes.

Runs with an AI step have a queue of their own, four at a time, so a long investigation or a run over many devices never holds up your other automations. After an approval, a run with no AI step left goes on in the ordinary queue.

For the Ask panel, the budgets and calls per hour end earlier, at the part not kept for automations. So a busy day of questions can't stop the automations, while automations may use everything. Days are UTC. The daily limits count started steps and questions, failed ones too.

Turning AI off also stops what is running or waiting: the step or question fails with the reason.

A call that times out or is stopped is not repeated, since the provider may bill it anyway, and an estimate of its tokens counts against the budgets. NetHelper tries again (twice at most, within the call timeout) only when Anthropic answers that it is busy or failing. A step that fails after spending tokens starts its cooldown like one that worked.

A budget is checked before each call, so one call can go past it by its own size. At 80% of a budget the **AI token budget nearly spent** alert is raised, and at 100% **AI token budget spent**. A refused key, an unreachable provider or a timeout raises **AI provider call failed**. These clear on their own (Settings → Alerts can turn them off).

These limits live in NetHelper. For Claude, also set a spend limit in the Claude Console, on a workspace of its own for NetHelper's key.

## What is kept, and where

- **Run history** keeps the answer, the model, the token counts and which sections were sent (names and sizes, or why one was left out), never the data itself. For AI Investigate, it keeps the report and the tools called with the size of each result, never the tool arguments or results. The data can include what only operators may see, and viewers can read run history. An answer that drew on config data (the config change section, or a `config_diff` call) is hidden from viewers, along with everything the steps after it say: the question of an approval, a message subject, an error. They see each step's name, status and branch. What the workflow sends on, such as an alert it raises or a message, is not hidden: an alert is shown to viewers too, so mind what you put in one.
- **The audit log** has a row for every read the step made (`ai.tool-call`, `via: automation`) every model call (`ai.llm-call`, with the run, the model and the tokens), and every action a Carry Out Proposals step took (`ai.action`, with who approved it).
- With **Anthropic**, the data a step sends goes to Anthropic's API under your account's terms. With a **local endpoint**, it stays on your network.

## Prompt injection

Device names, port descriptions, LLDP announcements and cloud alarm text are written by whoever controls the device or the client, and they reach the model. NetHelper frames everything it sends as data and tells the model never to follow instructions found there. The steps also can't act, and Investigate's tools only read: at worst, a successful injection skews the answer, which then goes only where your workflow sends it. Cap the severity, and don't let one AI answer alone trigger anything you wouldn't want triggered by a wrong answer.
