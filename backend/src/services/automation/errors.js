/**
 * A step that chose not to go on, without failing: the run records it as
 * 'held' with the reason, and the step's branch stops there (engine.js).
 * Used by the AI steps on cooldown, so a flapping trigger doesn't pay for
 * the same analysis again or send the same message twice.
 */
class StepHeld extends Error {}

/**
 * A step that needs a person's decision (User Approval): the run records it
 * as 'waiting' with `request` (what to ask, who may answer, for how long)
 * and the run pauses once every other branch has gone as far as it can.
 * The run goes on from there when the decision arrives (approvals.js).
 */
class StepWaiting extends Error {
  constructor(request) {
    super('Waiting for approval');
    this.request = request;
  }
}

module.exports = { StepHeld, StepWaiting };
