const express = require('express');
const { query, body, validationResult } = require('express-validator');
const { getPrisma } = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth.middleware');
const logger = require('../utils/logger');
const { forRole } = require('../services/automation/run-privacy');

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// Get all executions with pagination and filtering
router.get('/', [
  query('page').optional().isInt({ min: 1 }).toInt(),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
  query('status').optional().isIn(['pending', 'running', 'waiting', 'success', 'failed', 'cancelled']),
  query('automationId').optional().isUUID(),
  query('deviceId').optional().isUUID(),
  query('trigger').optional().isIn(['manual', 'schedule', 'alert', 'config-change']),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array(),
      });
    }

    const {
      page = 1,
      limit = 20,
      status,
      automationId,
      deviceId,
      trigger,
    } = req.query;

    const prisma = getPrisma();
    const skip = (page - 1) * limit;

    // Build where clause
    const where = {};
    if (status) where.status = status;
    if (automationId) where.automationId = automationId;
    if (deviceId) where.deviceId = deviceId;
    if (trigger) where.trigger = trigger === 'alert' ? { startsWith: 'alert:' } : trigger;

    const [executions, total] = await Promise.all([
      prisma.execution.findMany({
        where,
        skip,
        take: limit,
        include: {
          automation: {
            select: {
              id: true,
              name: true,
              category: true,
            },
          },
          device: {
            select: {
              id: true,
              name: true,
              serial: true,
              type: true,
            },
          },
          triggeredBy: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.execution.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    res.json({
      success: true,
      data: {
        executions: executions.map((run) => forRole(run, req.user.role)),
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNext: page < totalPages,
          hasPrev: page > 1,
        },
      },
    });
  } catch (error) {
    logger.error('Get executions error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch executions',
    });
  }
});

// User Approval steps (services/automation/approvals.js). Every role sees
// them, like run history; operators and admins decide (an admin when the
// step asks for one).
router.get('/approvals', [
  query('status').optional().isIn(['pending', 'approved', 'rejected', 'expired', 'cancelled']),
  query('executionId').optional().isUUID(),
  query('automationId').optional().isUUID(),
  query('limit').optional().isInt({ min: 1, max: 200 }).toInt(),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });
  try {
    const approvals = require('../services/automation/approvals');
    const rows = await approvals.list(req.query, req.user);
    res.json({ success: true, data: rows.map((row) => ({ ...row, canDecide: row.status === 'pending' && approvals.mayDecide(req.user, row.minRole) })) });
  } catch (error) {
    logger.error('List approvals error:', error);
    res.status(500).json({ success: false, error: 'Failed to list approvals' });
  }
});

const decideRoute = (decision) => [authorize('admin', 'operator'), [
  body('note').optional({ nullable: true }).isString().isLength({ max: 1000 }),
], async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, errors: errors.array() });
  try {
    const approvals = require('../services/automation/approvals');
    const approval = await approvals.decide(req.params.approvalId, { decision, user: req.user, note: req.body?.note });
    res.json({ success: true, data: approval });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, error: error.message });
    logger.error('Decide approval error:', error);
    res.status(500).json({ success: false, error: 'Failed to record the decision' });
  }
}];
router.post('/approvals/:approvalId/approve', ...decideRoute('approved'));
router.post('/approvals/:approvalId/reject', ...decideRoute('rejected'));

// Get execution by ID
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const prisma = getPrisma();

    const execution = await prisma.execution.findUnique({
      where: { id },
      include: {
        automation: {
          select: {
            id: true,
            name: true,
            category: true,
          },
        },
        device: {
          select: {
            id: true,
            name: true,
            serial: true,
            type: true,
            model: true,
            ipAddress: true,
          },
        },
        triggeredBy: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
    });

    if (!execution) {
      return res.status(404).json({
        success: false,
        error: 'Execution not found',
      });
    }

    res.json({
      success: true,
      data: forRole(execution, req.user.role),
    });
  } catch (error) {
    logger.error('Get execution error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch execution',
    });
  }
});

// Cancel execution
router.patch('/:id/cancel', authorize('admin', 'operator'), async (req, res) => {
  try {
    const { id } = req.params;
    const prisma = getPrisma();

    // Check if execution exists and can be cancelled
    const execution = await prisma.execution.findUnique({
      where: { id },
    });

    if (!execution) {
      return res.status(404).json({
        success: false,
        error: 'Execution not found',
      });
    }

    if (!['pending', 'running', 'waiting'].includes(execution.status)) {
      return res.status(400).json({
        success: false,
        error: 'Execution cannot be cancelled',
      });
    }

    // A pending run never starts, and a waiting one never resumes, so this
    // route reports their end; a running one reports its own.
    const wasPending = execution.status === 'pending' || execution.status === 'waiting';
    if (execution.status === 'waiting') await require('../services/automation/approvals').cancelForExecution(id);

    // Update execution status
    const updatedExecution = await prisma.execution.update({
      where: { id },
      data: {
        status: 'cancelled',
        completedAt: new Date(),
        // While it waited for approval nothing ran: the time worked is saved.
        duration: execution.status === 'waiting' || !execution.startedAt
          ? execution.duration ?? null
          : Date.now() - execution.startedAt.getTime(),
      },
      include: {
        automation: {
          select: {
            id: true,
            name: true,
            category: true,
          },
        },
        device: {
          select: {
            id: true,
            name: true,
            serial: true,
          },
        },
      },
    });

    // A pending run never starts now; a running one stops before its next
    // step and reports its own completion.
    if (wasPending) {
      try {
        require('../websocket/socket.handler').getIO().emit('automation:completed', {
          executionId: id,
          automationId: execution.automationId,
          automation: updatedExecution.automation,
          deviceId: execution.deviceId || null,
          status: 'cancelled',
          trigger: execution.trigger,
        });
      } catch {
        // Socket.io not initialised (tests).
      }
    }
    logger.info('Execution cancelled', { executionId: id, userId: req.user.id });

    res.json({
      success: true,
      data: updatedExecution,
    });
  } catch (error) {
    logger.error('Cancel execution error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to cancel execution',
    });
  }
});

// Get execution statistics
router.get('/stats/summary', async (req, res) => {
  try {
    const prisma = getPrisma();

    const [
      totalExecutions,
      runningExecutions,
      successfulExecutions,
      failedExecutions,
      recentExecutions,
    ] = await Promise.all([
      prisma.execution.count(),
      prisma.execution.count({ where: { status: 'running' } }),
      prisma.execution.count({ where: { status: 'success' } }),
      prisma.execution.count({ where: { status: 'failed' } }),
      prisma.execution.count({
        where: {
          createdAt: {
            gte: new Date(Date.now() - 24 * 60 * 60 * 1000), // Last 24 hours
          },
        },
      }),
    ]);

    const successRate = totalExecutions > 0 
      ? Math.round((successfulExecutions / totalExecutions) * 100)
      : 0;

    const stats = {
      total: totalExecutions,
      running: runningExecutions,
      successful: successfulExecutions,
      failed: failedExecutions,
      recent24h: recentExecutions,
      successRate,
    };

    res.json({
      success: true,
      data: stats,
    });
  } catch (error) {
    logger.error('Get execution stats error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch execution statistics',
    });
  }
});

// Get executions for a specific automation
router.get('/automation/:automationId', [
  query('page').optional().isInt({ min: 1 }).toInt(),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
  query('status').optional().isIn(['pending', 'running', 'waiting', 'success', 'failed', 'cancelled']),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array(),
      });
    }

    const { automationId } = req.params;
    const { page = 1, limit = 20, status } = req.query;
    const prisma = getPrisma();
    const skip = (page - 1) * limit;

    // Build where clause
    const where = { automationId };
    if (status) where.status = status;

    const [executions, total] = await Promise.all([
      prisma.execution.findMany({
        where,
        skip,
        take: limit,
        include: {
          device: {
            select: {
              id: true,
              name: true,
              serial: true,
              type: true,
            },
          },
          triggeredBy: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.execution.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    res.json({
      success: true,
      data: {
        executions: executions.map((run) => forRole(run, req.user.role)),
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNext: page < totalPages,
          hasPrev: page > 1,
        },
      },
    });
  } catch (error) {
    logger.error('Get automation executions error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch automation executions',
    });
  }
});

// Get executions for a specific device
router.get('/device/:deviceId', [
  query('page').optional().isInt({ min: 1 }).toInt(),
  query('limit').optional().isInt({ min: 1, max: 100 }).toInt(),
  query('status').optional().isIn(['pending', 'running', 'waiting', 'success', 'failed', 'cancelled']),
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        errors: errors.array(),
      });
    }

    const { deviceId } = req.params;
    const { page = 1, limit = 20, status } = req.query;
    const prisma = getPrisma();
    const skip = (page - 1) * limit;

    // Build where clause
    const where = { deviceId };
    if (status) where.status = status;

    const [executions, total] = await Promise.all([
      prisma.execution.findMany({
        where,
        skip,
        take: limit,
        include: {
          automation: {
            select: {
              id: true,
              name: true,
              category: true,
            },
          },
          triggeredBy: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.execution.count({ where }),
    ]);

    const totalPages = Math.ceil(total / limit);

    res.json({
      success: true,
      data: {
        executions: executions.map((run) => forRole(run, req.user.role)),
        pagination: {
          page,
          limit,
          total,
          totalPages,
          hasNext: page < totalPages,
          hasPrev: page > 1,
        },
      },
    });
  } catch (error) {
    logger.error('Get device executions error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch device executions',
    });
  }
});

module.exports = router;