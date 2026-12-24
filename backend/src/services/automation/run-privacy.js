/**
 * What run history shows to people who may not read configurations.
 *
 * An AI step that was given config data (a config-diff section, a config_diff
 * tool call) marks its answer `ai.readConfig`: the answer can quote the
 * configuration, and so can anything a later step did with it (a question, a
 * message subject, an error). Backup contents need an operator, so a viewer
 * gets such a run without what those steps say: from the first marked step
 * on, only each step's name, status and branch are kept, with `hidden: true`.
 * Events go to everyone signed in, so they always carry the viewer's version.
 *
 * What an automation sends on (an alert it raises, an email) is its author's
 * choice and isn't changed.
 */

const { CONFIG_ROLES } = require('../../constants/ai');

const HIDDEN_ERROR = 'A step failed; operators and admins can see why';
const HIDDEN_QUESTION = 'Only operators and admins can read this question: it draws on configuration data.';

const mayReadConfig = (role) => CONFIG_ROLES.includes(role);
const firstMarked = (results) => (Array.isArray(results) ? results.findIndex((r) => r?.result?.ai?.readConfig) : -1);

/** Whether an AI answer in these step results came from config data. */
const readConfig = (results) => firstMarked(results) >= 0;

function hiddenStep({ nodeId, label, type, status, result, detail }) {
  return {
    nodeId,
    label,
    type,
    status,
    ...(['true', 'false'].includes(result) ? { result } : {}),
    ...(detail?.decision ? { detail: { decision: detail.decision, by: detail.by, at: detail.at } } : {}),
    hidden: true,
  };
}

/** An Execution (or { output, error }) as someone who may not read configs sees it. */
function withoutConfig(run) {
  const results = run?.output?.results;
  const from = firstMarked(results);
  if (from < 0) return run;
  const hidesFailure = results.slice(from).some((r) => r.status === 'failed');
  return {
    ...run,
    output: { ...run.output, results: results.map((r, i) => (i < from ? r : hiddenStep(r))) },
    ...(run.error && hidesFailure ? { error: HIDDEN_ERROR } : {}),
  };
}

/** An Execution as `role` may see it. */
const forRole = (run, role) => (mayReadConfig(role) ? run : withoutConfig(run));

module.exports = { mayReadConfig, readConfig, withoutConfig, forRole, HIDDEN_ERROR, HIDDEN_QUESTION };
