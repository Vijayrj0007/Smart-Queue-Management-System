/**
 * Queue Controller
 * Handles queue CRUD and status management
 */
const { query } = require('../config/db');

/**
 * GET /api/queues/:id
 * Get queue detail with live status
 */
const getQueueById = async (req, res) => {
  try {
    const { id } = req.params;

    const queueResult = await query(
      `SELECT q.*, l.name as location_name, l.type as location_type, l.address as location_address
       FROM queues q
       JOIN locations l ON l.id = q.location_id
       WHERE q.id = $1`,
      [id]
    );

    if (queueResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Queue not found.' });
    }

    // Get waiting tokens
    const waitingResult = await query(
      `SELECT t.id, t.token_number, t.position, t.is_priority, t.estimated_wait, t.status, t.booked_at,
              u.name as user_name
       FROM tokens t
       JOIN users u ON u.id = t.user_id
       WHERE t.queue_id = $1 AND t.status IN ('waiting', 'called', 'serving')
       ORDER BY t.is_priority DESC, t.position ASC`,
      [id]
    );

    // Get stats
    const statsResult = await query(
      `SELECT 
        COUNT(CASE WHEN status = 'waiting' THEN 1 END) as waiting_count,
        COUNT(CASE WHEN status = 'serving' THEN 1 END) as serving_count,
        COUNT(CASE WHEN status IN ('completed', 'skipped') AND date(booked_at) = date('now') THEN 1 END) as today_served,
        COALESCE(AVG(CASE WHEN status = 'completed' AND completed_at IS NOT NULL AND called_at IS NOT NULL
          THEN (julianday(completed_at) - julianday(called_at)) * 1440 END), 0) as avg_service_time
       FROM tokens
       WHERE queue_id = $1 AND date(booked_at) = date('now')`,
      [id]
    );

    res.json({
      success: true,
      data: {
        queue: queueResult.rows[0],
        tokens: waitingResult.rows,
        stats: statsResult.rows[0]
      }
    });
  } catch (error) {
    console.error('Get queue error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch queue.' });
  }
};

/**
 * POST /api/queues
 * Create a new queue (admin only)
 */
const createQueue = async (req, res) => {
  try {
    const { location_id, name, description, prefix, max_capacity, avg_service_time } = req.body;

    // Verify location exists
    const locationCheck = await query('SELECT id FROM locations WHERE id = $1', [location_id]);
    if (locationCheck.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Location not found.' });
    }

    const result = await query(
      `INSERT INTO queues (location_id, name, description, prefix, max_capacity, avg_service_time)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [location_id, name, description, prefix || 'A', max_capacity || 100, avg_service_time || 5]
    );

    res.status(201).json({
      success: true,
      message: 'Queue created successfully.',
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Create queue error:', error);
    res.status(500).json({ success: false, message: 'Failed to create queue.' });
  }
};

/**
 * PUT /api/queues/:id
 * Update queue settings (admin only)
 */
const updateQueue = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, description, prefix, max_capacity, avg_service_time, status } = req.body;

    const result = await query(
      `UPDATE queues SET
        name = COALESCE($1, name),
        description = COALESCE($2, description),
        prefix = COALESCE($3, prefix),
        max_capacity = COALESCE($4, max_capacity),
        avg_service_time = COALESCE($5, avg_service_time),
        status = COALESCE($6, status),
        updated_at = datetime('now')
       WHERE id = $7
       RETURNING *`,
      [name, description, prefix, max_capacity, avg_service_time, status, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Queue not found.' });
    }

    res.json({
      success: true,
      message: 'Queue updated successfully.',
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Update queue error:', error);
    res.status(500).json({ success: false, message: 'Failed to update queue.' });
  }
};

/**
 * DELETE /api/queues/:id
 * Delete a queue (admin only)
 */
const deleteQueue = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await query('SELECT id, name FROM queues WHERE id = $1', [id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Queue not found.' });
    }

    await query('DELETE FROM queues WHERE id = $1', [id]);

    res.json({
      success: true,
      message: `Queue "${existing.rows[0].name}" deleted successfully.`
    });
  } catch (error) {
    console.error('Delete queue error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete queue.' });
  }
};

/**
 * PUT /api/queues/:id/reset
 * Reset a queue for a new day (admin only)
 */
const resetQueue = async (req, res) => {
  try {
    const { id } = req.params;

    await query(
      `UPDATE queues SET current_number = 0, now_serving = 0, updated_at = datetime('now') WHERE id = $1`,
      [id]
    );

    // Cancel all waiting tokens
    await query(
      `UPDATE tokens SET status = 'cancelled' WHERE queue_id = $1 AND status IN ('waiting', 'called')`,
      [id]
    );

    res.json({
      success: true,
      message: 'Queue reset successfully.'
    });
  } catch (error) {
    console.error('Reset queue error:', error);
    res.status(500).json({ success: false, message: 'Failed to reset queue.' });
  }
};

module.exports = { getQueueById, createQueue, updateQueue, deleteQueue, resetQueue };
