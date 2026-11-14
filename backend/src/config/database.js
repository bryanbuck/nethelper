const { PrismaClient } = require('@prisma/client');
const logger = require('../utils/logger');
const queryStats = require('../utils/query-stats');
const { shorten } = require('../utils/query-stats');

let prisma;
let lastSlowLogAt = 0;

/**
 * Establishes connection to the PostgreSQL database using Prisma ORM.
 * Configures logging levels based on environment (verbose in development, errors only in production).
 * Initializes the global Prisma client instance for use throughout the application.
 * 
 * @returns {Promise<void>} Promise that resolves when database connection is established
 * @throws {Error} If database connection fails
 */
async function connectDatabase() {
  try {
    // Queries arrive as events, not stdout lines: every one is timed for the
    // System Status page's slow-query count (utils/query-stats.js).
    prisma = new PrismaClient({
      log: [
        { emit: 'event', level: 'query' },
        ...(process.env.NODE_ENV === 'development' ? ['info', 'warn', 'error'] : ['error']),
      ],
    });
    prisma.$on('query', (event) => {
      queryStats.record(event.query, event.duration);
      // One log line a minute at most: a struggling database must not fill the log too.
      if (event.duration >= queryStats.thresholdMs && Date.now() - lastSlowLogAt >= 60000) {
        lastSlowLogAt = Date.now();
        logger.warn(`Slow query (${event.duration} ms): ${shorten(event.query)}`);
      }
    });

    await prisma.$connect();
    logger.info('Database connected successfully');
  } catch (error) {
    logger.error('Database connection failed:', error);
    throw error;
  }
}

/**
 * Gracefully disconnects from the database and cleans up the Prisma client.
 * Should be called during application shutdown to ensure proper cleanup of database connections.
 * Safely handles cases where the database connection was never established.
 * 
 * @returns {Promise<void>} Promise that resolves when disconnection is complete
 */
async function disconnectDatabase() {
  if (prisma) {
    await prisma.$disconnect();
    logger.info('Database disconnected');
  }
}

/**
 * Returns the initialized Prisma client instance for database operations.
 * Provides access to all database models and operations throughout the application.
 * Ensures the database connection has been established before allowing access.
 * 
 * @returns {PrismaClient} The initialized Prisma client instance
 * @throws {Error} If database hasn't been initialized yet
 */
function getPrisma() {
  if (!prisma) {
    throw new Error('Database not initialized. Call connectDatabase() first.');
  }
  return prisma;
}

module.exports = {
  connectDatabase,
  disconnectDatabase,
  getPrisma,
};
