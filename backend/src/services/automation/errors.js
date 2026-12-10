/**
 * A step that chose not to go on, without failing: the run records it as
 * 'held' with the reason, and the step's branch stops there (engine.js).
 * Used by AI Analyze on cooldown, so a flapping trigger doesn't pay for the
 * same analysis again or send the same message twice.
 */
class StepHeld extends Error {}

module.exports = { StepHeld };
