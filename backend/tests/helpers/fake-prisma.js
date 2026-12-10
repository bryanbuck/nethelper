/**
 * Minimal in-memory stand-in for the Prisma client: just the calls the auth
 * and user routes make. Tests mock config/database so getPrisma() returns
 * this, and never touch a real database.
 */
const crypto = require('crypto');
const { OWNED_MODELS } = require('../../src/services/user-lifecycle');

function pick(row, select) {
  if (!row || !select) return row ? { ...row } : null;
  return Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k]]));
}

function matches(row, where = {}) {
  return Object.entries(where).every(([k, v]) => row[k] === v);
}

function createFakePrisma() {
  const users = [];
  const user = {
    rows: users,
    async findUnique({ where, select }) {
      return pick(users.find((u) => matches(u, where)), select);
    },
    async findFirst({ where, select }) {
      return pick(users.find((u) => matches(u, where)), select);
    },
    async findMany({ where, select } = {}) {
      return users.filter((u) => matches(u, where)).map((u) => pick(u, select));
    },
    async count({ where } = {}) {
      return users.filter((u) => matches(u, where)).length;
    },
    async create({ data, select }) {
      const row = { id: crypto.randomUUID(), refreshToken: null, tokenVersion: 0, lastLogin: null, createdAt: new Date(), ...data };
      users.push(row);
      return pick(row, select);
    },
    async update({ where, data, select }) {
      const row = users.find((u) => matches(u, where));
      if (!row) throw new Error('Record to update not found');
      for (const [k, v] of Object.entries(data)) {
        row[k] = v && typeof v === 'object' && 'increment' in v ? (row[k] ?? 0) + v.increment : v;
      }
      return pick(row, select);
    },
    async delete({ where }) {
      const index = users.findIndex((u) => matches(u, where));
      if (index === -1) throw new Error('Record to delete does not exist');
      return users.splice(index, 1)[0];
    },
  };

  const client = { user };
  // Tables with a createdBy userId (see services/user-lifecycle.js).
  for (const model of OWNED_MODELS) {
    const rows = [];
    client[model] = {
      rows,
      async updateMany({ where, data }) {
        const hit = rows.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      },
    };
  }
  // Saved filters (role-gates SELF_SERVICE routes): an empty table
  client.savedDeviceFilter = {
    async findMany() { return []; },
    async findFirst() { return null; },
    async count() { return 0; },
  };
  // API tokens (routes/api-token.routes.js, the MCP token check) and the
  // audit rows they write. Device groups only answer the scope check.
  const tokens = [];
  const withSelect = (row, { select, include } = {}) => {
    if (!row) return null;
    const out = pick(row, select);
    const join = include?.user || select?.user;
    if (join) out.user = pick(users.find((u) => u.id === row.userId), join.select);
    return out;
  };
  client.apiToken = {
    rows: tokens,
    async findUnique(args) { return withSelect(tokens.find((t) => matches(t, args.where)), args); },
    async findMany(args = {}) { return tokens.filter((t) => matches(t, args.where)).map((t) => withSelect(t, args)); },
    async count({ where } = {}) { return tokens.filter((t) => matches(t, where)).length; },
    async create(args) {
      const now = new Date();
      const row = { id: crypto.randomUUID(), deviceScope: null, lastUsedAt: null, lastUsedIp: null, createdAt: now, updatedAt: now, ...args.data };
      tokens.push(row);
      return withSelect(row, args);
    },
    async update(args) {
      const row = tokens.find((t) => matches(t, args.where));
      if (!row) throw new Error('Record to update not found');
      Object.assign(row, args.data, { updatedAt: new Date() });
      return withSelect(row, args);
    },
    async delete({ where }) {
      const index = tokens.findIndex((t) => matches(t, where));
      if (index === -1) throw new Error('Record to delete does not exist');
      return tokens.splice(index, 1)[0];
    },
    async deleteMany({ where } = {}) {
      const keep = tokens.filter((t) => !matches(t, where));
      const count = tokens.length - keep.length;
      tokens.splice(0, tokens.length, ...keep);
      return { count };
    },
  };
  const auditRows = [];
  client.auditLog = {
    rows: auditRows,
    async create({ data }) {
      const row = { id: crypto.randomUUID(), createdAt: new Date(), ...data };
      auditRows.push(row);
      return row;
    },
  };
  const groups = [];
  client.deviceGroup = {
    rows: groups,
    async findMany({ where } = {}) {
      const ids = where?.id?.in;
      return groups.filter((g) => !ids || ids.includes(g.id)).map((g) => ({ id: g.id }));
    },
  };
  client.$transaction = async (fn) => fn(client);
  return client;
}

module.exports = { createFakePrisma };
