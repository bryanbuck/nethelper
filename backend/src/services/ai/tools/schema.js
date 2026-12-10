/**
 * Argument checking for AI tools. A tool's `inputSchema` is plain JSON Schema
 * (what MCP lists to clients), limited to the subset tools need: an object of
 * string / integer / number / boolean / array-of-string properties with
 * enum, minLength/maxLength, pattern, minimum/maximum, maxItems, required and
 * default. Anything not in `properties` is refused: a model that invents an
 * argument gets told, rather than silently ignored.
 */

const TYPES = {
  string: (v) => typeof v === 'string',
  integer: (v) => Number.isInteger(v),
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  boolean: (v) => typeof v === 'boolean',
  array: (v) => Array.isArray(v),
};

function checkValue(name, spec, value, errors) {
  const is = TYPES[spec.type];
  if (!is) throw new Error(`Unsupported schema type ${spec.type} for ${name}`);
  // Clients often send numbers as strings; accept a clean integer/number string.
  if ((spec.type === 'integer' || spec.type === 'number') && typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    value = Number(value);
  }
  if (!is(value)) {
    errors.push(`${name} must be ${spec.type === 'array' ? 'a list' : `a ${spec.type}`}`);
    return undefined;
  }
  if (spec.type === 'string') {
    value = value.trim();
    if (spec.minLength !== undefined && value.length < spec.minLength) errors.push(`${name} needs at least ${spec.minLength} characters`);
    if (spec.maxLength !== undefined && value.length > spec.maxLength) errors.push(`${name} is at most ${spec.maxLength} characters`);
    if (spec.pattern && !new RegExp(spec.pattern).test(value)) errors.push(`${name} is not in the expected form`);
  }
  if (spec.type === 'integer' || spec.type === 'number') {
    if (spec.minimum !== undefined && value < spec.minimum) errors.push(`${name} is at least ${spec.minimum}`);
    if (spec.maximum !== undefined && value > spec.maximum) errors.push(`${name} is at most ${spec.maximum}`);
  }
  if (spec.enum && !spec.enum.includes(value)) errors.push(`${name} is one of: ${spec.enum.join(', ')}`);
  if (spec.type === 'array') {
    if (spec.maxItems !== undefined && value.length > spec.maxItems) errors.push(`${name} has at most ${spec.maxItems} items`);
    const items = spec.items || { type: 'string' };
    value = value.map((item, i) => checkValue(`${name}[${i}]`, items, item, errors));
  }
  return value;
}

/**
 * @param {Object} schema  JSON Schema, type object
 * @param {*} input        the arguments as received
 * @returns {{ value: Object, errors: string[] }} value with defaults applied
 */
function validateArgs(schema, input) {
  const errors = [];
  const args = input === undefined || input === null ? {} : input;
  if (typeof args !== 'object' || Array.isArray(args)) return { value: {}, errors: ['Arguments must be an object'] };
  const properties = schema?.properties || {};
  const value = {};
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(properties, key)) errors.push(`Unknown argument ${key}`);
  }
  for (const [key, spec] of Object.entries(properties)) {
    const given = args[key];
    if (given === undefined || given === null || given === '') {
      if (spec.default !== undefined) value[key] = spec.default;
      else if ((schema.required || []).includes(key)) errors.push(`${key} is required`);
      continue;
    }
    const checked = checkValue(key, spec, given, errors);
    if (checked !== undefined) value[key] = checked;
  }
  return { value, errors };
}

/** Checks a tool's schema once, at registration, so a typo fails at startup. */
function assertSchema(name, schema) {
  if (schema?.type !== 'object') throw new Error(`Tool ${name}: inputSchema must be an object schema`);
  for (const [key, spec] of Object.entries(schema.properties || {})) {
    if (!TYPES[spec.type]) throw new Error(`Tool ${name}: ${key} has unsupported type ${spec.type}`);
    if (!spec.description) throw new Error(`Tool ${name}: ${key} needs a description`);
  }
  for (const key of schema.required || []) {
    if (!schema.properties?.[key]) throw new Error(`Tool ${name}: required ${key} is not a property`);
  }
}

module.exports = { validateArgs, assertSchema };
