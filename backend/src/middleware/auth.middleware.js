const jwt = require('jsonwebtoken');
const { getPrisma } = require('../config/database');
const { debugLog, Services } = require('../utils/debug-logger');
const apiTokenService = require('../services/api-token.service');

// Create service-specific logger
const logger = debugLog.createLogger(Services.AUTH);

// An access token is valid only for the user's current tokenVersion. Tokens
// issued before the claim existed carry none and count as version 0.
function tokenVersionMatches(decoded, user) {
  return (decoded.tv ?? 0) === (user.tokenVersion ?? 0);
}

async function authenticate(req, res, next) {
  const requestId = Math.random().toString(36).substring(7);
  logger.debug('Authentication middleware started', {
    method: req.method,
    url: req.url,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
    origin: req.get('Origin')
  }, requestId);

  try {
    // Get token from header
    const authHeader = req.headers.authorization;
    logger.debug('Checking authorization header', {
      hasAuthHeader: !!authHeader,
      authHeaderType: authHeader ? (authHeader.startsWith('Bearer ') ? 'Bearer' : 'Other') : 'None',
      authHeaderLength: authHeader?.length
    }, requestId);

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      logger.warn('No valid authorization header found', {}, requestId);
      return res.status(401).json({
        success: false,
        error: 'No token provided',
      });
    }

    const token = authHeader.substring(7);
    // API tokens are for the MCP and metrics endpoints only: on the REST API
    // they would bypass the token's data classes and device scope.
    if (apiTokenService.looksLikeApiToken(token)) {
      return res.status(401).json({
        success: false,
        error: 'API tokens are accepted only by the MCP and metrics endpoints',
        code: 'API_TOKEN_NOT_ACCEPTED',
      });
    }
    logger.debug('Token extracted', {
      tokenLength: token.length,
      tokenPrefix: token.substring(0, 10) + '...'
    }, requestId);

    // Verify token
    logger.debug('Verifying JWT token', {}, requestId);
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    logger.success('Token verified successfully', {
      userId: decoded.userId,
      iat: decoded.iat,
      exp: decoded.exp,
      isExpired: decoded.exp * 1000 < Date.now()
    }, requestId);

    // Get user from database
    logger.debug('Fetching user from database', { userId: decoded.userId }, requestId);
    const prisma = getPrisma();
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        tokenVersion: true,
      },
    });

    if (!user) {
      logger.warn('User not found in database', { userId: decoded.userId }, requestId);
      return res.status(401).json({
        success: false,
        error: 'User not found',
      });
    }

    // The password was changed or reset after this token was issued.
    if (!tokenVersionMatches(decoded, user)) {
      logger.warn('Token from an ended session', { userId: user.id }, requestId);
      return res.status(401).json({
        success: false,
        error: 'Session ended',
      });
    }

    logger.success('User found and authenticated', {
      userId: user.id,
      email: user.email,
      role: user.role
    }, requestId);

    // Attach user to request
    const { tokenVersion: _tokenVersion, ...publicUser } = user;
    req.user = publicUser;
    next();
  } catch (error) {
    logger.error('Authentication error', {
      message: error.message,
      name: error.name,
      stack: error.stack
    }, requestId);
    
    if (error.name === 'JsonWebTokenError') {
      logger.warn('Invalid JWT token format', {}, requestId);
      return res.status(401).json({
        success: false,
        error: 'Invalid token',
      });
    }
    
    if (error.name === 'TokenExpiredError') {
      logger.warn('JWT token expired', {
        expiredAt: error.expiredAt,
        now: new Date()
      }, requestId);
      return res.status(401).json({
        success: false,
        error: 'Token expired',
      });
    }
    
    return res.status(500).json({
      success: false,
      error: 'Authentication failed',
    });
  }
}

/**
 * Authentication for the MCP endpoint (ROADMAP item 25): a personal API token
 * (`Authorization: Bearer nh_…`), never a session JWT. Sets `req.user` (the
 * owner, with the token's effective role) and `req.apiToken` ({ id, name,
 * role, dataClasses, deviceScope }). Every failure is the same 401, so the
 * reply never says whether a token exists.
 */
async function authenticateApiToken(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.substring(7).trim() : '';
  const refuse = (error) => res.status(401)
    .set('WWW-Authenticate', 'Bearer realm="NetHelper"')
    .json({ success: false, error });
  if (!apiTokenService.looksLikeApiToken(token)) return refuse('An API token is required');
  try {
    const result = await apiTokenService.verify(token, { ip: req.ip });
    if (!result) return refuse('Invalid API token');
    if (result.expired) return refuse('API token expired');
    req.user = result.user;
    req.apiToken = result.apiToken;
    return next();
  } catch (error) {
    logger.error('API token check failed', { message: error.message });
    return res.status(500).json({ success: false, error: 'Authentication failed' });
  }
}

function authorize(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        error: 'Not authenticated',
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        error: 'Insufficient permissions',
      });
    }

    next();
  };
}

module.exports = {
  authenticate,
  authenticateApiToken,
  authorize,
  tokenVersionMatches,
};
