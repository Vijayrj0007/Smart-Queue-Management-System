/**
 * Token Controller
 * Core booking and queue management logic
 * Handles token booking, cancellation, calling, skipping, and priority
 */
const { query, getClient } = require('../config/db');

/**
 * POST /api/tokens/book
 * Book a digital token for a queue
 */
const bookToken = async (req, res) => {
  const client = await getClient();
  
  try {
    const { queue_id, notes } = req.body;
    const userId = req.user.id;

    await client.query('BEGIN');

    // Check if queue exists and is active
    const queueResult = await client.query(
      'SELECT * FROM queues WHERE id = $1 AND status = $2',
      [queue_id, 'active']
    );

    if (queueResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        message: 'Queue not found or is not active.'
      });
    }

    const queue = queueResult.rows[0];

    // Check if user already has an active token in this queue
    const existingToken = await client.query(
      `SELECT id FROM tokens WHERE queue_id = $1 AND user_id = $2 AND status IN ('waiting', 'called', 'serving')`,
      [queue_id, userId]
    );

    if (existingToken.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: 'You already have an active token in this queue.'
      });
    }

    // Check capacity
    const waitingCount = await client.query(
      `SELECT COUNT(*) as count FROM tokens WHERE queue_id = $1 AND status IN ('waiting', 'called', 'serving')`,
      [queue_id]
    );

    if (parseInt(waitingCount.rows[0].count) >= queue.max_capacity) {
      await client.query('ROLLBACK');
      return res.status(400).json({
        success: false,
        message: 'This queue is currently full. Please try again later.'
      });
    }

    // Increment queue counter
    await client.query(
      `UPDATE queues SET current_number = current_number + 1, updated_at = datetime('now') WHERE id = $1`,
      [queue_id]
    );
    
    const updatedQueue = await client.query(
      'SELECT current_number, prefix FROM queues WHERE id = $1',
      [queue_id]
    );

    const newNumber = updatedQueue.rows[0].current_number;
    const prefix = updatedQueue.rows[0].prefix;
    const tokenNumber = `${prefix}${String(newNumber).padStart(3, '0')}`;

    // Calculate position and estimated wait
    const position = parseInt(waitingCount.rows[0].count) + 1;
    const estimatedWait = position * queue.avg_service_time;

    // Create the token
    const tokenResult = await client.query(
      `INSERT INTO tokens (token_number, queue_id, user_id, status, position, estimated_wait, notes)
       VALUES ($1, $2, $3, 'waiting', $4, $5, $6)
       RETURNING *`,
      [tokenNumber, queue_id, userId, position, estimatedWait, notes]
    );

    // Create notification
    const locationResult = await client.query(
      'SELECT l.name as location_name FROM locations l JOIN queues q ON q.location_id = l.id WHERE q.id = $1',
      [queue_id]
    );

    await client.query(
      `INSERT INTO notifications (user_id, title, message, type, data)
       VALUES ($1, $2, $3, 'success', $4)`,
      [
        userId,
        'Token Booked Successfully',
        `Your token ${tokenNumber} has been booked for ${queue.name} at ${locationResult.rows[0]?.location_name || 'Unknown'}. Position: ${position}, Estimated wait: ${estimatedWait} minutes.`,
        JSON.stringify({ token_id: tokenResult.rows[0].id, queue_id, token_number: tokenNumber })
      ]
    );

    await client.query('COMMIT');

    const token = tokenResult.rows[0];

    // Emit real-time update via Socket.io
    if (req.app.get('io')) {
      req.app.get('io').to(`queue-${queue_id}`).emit('queue-update', {
        type: 'new-token',
        queueId: queue_id,
        token: {
          id: token.id,
          tokenNumber: token.token_number,
          position: token.position,
          status: token.status
        }
      });
    }

    res.status(201).json({
      success: true,
      message: `Token ${tokenNumber} booked successfully!`,
      data: {
        ...token,
        queue_name: queue.name,
        location_name: locationResult.rows[0]?.location_name
      }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Book token error:', error);
    res.status(500).json({ success: false, message: 'Failed to book token.' });
  } finally {
    client.release();
  }
};

/**
 * GET /api/tokens/my
 * Get user's active tokens
 */
const getMyTokens = async (req, res) => {
  try {
    const result = await query(
      `SELECT t.*, q.name as queue_name, q.prefix, q.now_serving, q.avg_service_time, q.status as queue_status,
              l.name as location_name, l.type as location_type, l.address as location_address,
              (SELECT COUNT(*) FROM tokens t2 
               WHERE t2.queue_id = t.queue_id 
               AND t2.status = 'waiting' 
               AND (t2.is_priority > t.is_priority OR (t2.is_priority = t.is_priority AND t2.position < t.position))
              ) as people_ahead
       FROM tokens t
       JOIN queues q ON q.id = t.queue_id
       JOIN locations l ON l.id = q.location_id
       WHERE t.user_id = $1 AND t.status IN ('waiting', 'called', 'serving')
       ORDER BY t.booked_at DESC`,
      [req.user.id]
    );

    // Recalculate estimated wait for each token
    const tokens = result.rows.map(token => ({
      ...token,
      estimated_wait: Math.max(0, parseInt(token.people_ahead) * parseInt(token.avg_service_time)),
      people_ahead: parseInt(token.people_ahead)
    }));

    res.json({
      success: true,
      data: tokens
    });
  } catch (error) {
    console.error('Get my tokens error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch tokens.' });
  }
};

/**
 * GET /api/tokens/history
 * Get user's booking history
 */
const getTokenHistory = async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    const offset = (page - 1) * limit;

    const countResult = await query(
      `SELECT COUNT(*) as count FROM tokens WHERE user_id = $1`,
      [req.user.id]
    );

    const result = await query(
      `SELECT t.*, q.name as queue_name, q.prefix,
              l.name as location_name, l.type as location_type
       FROM tokens t
       JOIN queues q ON q.id = t.queue_id
       JOIN locations l ON l.id = q.location_id
       WHERE t.user_id = $1
       ORDER BY t.booked_at DESC
       LIMIT $2 OFFSET $3`,
      [req.user.id, parseInt(limit), parseInt(offset)]
    );

    res.json({
      success: true,
      data: {
        tokens: result.rows,
        pagination: {
          total: parseInt(countResult.rows[0].count),
          page: parseInt(page),
          limit: parseInt(limit),
          totalPages: Math.ceil(parseInt(countResult.rows[0].count) / limit)
        }
      }
    });
  } catch (error) {
    console.error('Get token history error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch history.' });
  }
};

/**
 * PUT /api/tokens/:id/cancel
 * Cancel a token
 */
const cancelToken = async (req, res) => {
  try {
    const { id } = req.params;

    // Fetch first, then update (SQLite RETURNING with subquery is complex)
    const existing = await query(
      `SELECT t.*, q.name as queue_name FROM tokens t JOIN queues q ON q.id = t.queue_id
       WHERE t.id = $1 AND t.user_id = $2 AND t.status IN ('waiting', 'called')`,
      [id, req.user.id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Token not found or cannot be cancelled.'
      });
    }

    await query(
      `UPDATE tokens SET status = 'cancelled', completed_at = datetime('now') WHERE id = $1`,
      [id]
    );

    const token = existing.rows[0];

    // Emit real-time update
    if (req.app.get('io')) {
      req.app.get('io').to(`queue-${token.queue_id}`).emit('queue-update', {
        type: 'token-cancelled',
        queueId: token.queue_id,
        tokenId: token.id
      });
    }

    res.json({
      success: true,
      message: `Token ${token.token_number} cancelled successfully.`,
      data: { ...token, status: 'cancelled' }
    });
  } catch (error) {
    console.error('Cancel token error:', error);
    res.status(500).json({ success: false, message: 'Failed to cancel token.' });
  }
};

/**
 * GET /api/tokens/queue/:queueId
 * Get all tokens in a queue (admin)
 */
const getQueueTokens = async (req, res) => {
  try {
    const { queueId } = req.params;
    const { status } = req.query;

    let conditions = ['t.queue_id = $1', "date(t.booked_at) = date('now')"];
    let params = [queueId];

    if (status) {
      conditions.push('t.status = $2');
      params.push(status);
    }

    const result = await query(
      `SELECT t.*, u.name as user_name, u.phone as user_phone, u.email as user_email
       FROM tokens t
       JOIN users u ON u.id = t.user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY t.is_priority DESC, t.position ASC`,
      params
    );

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Get queue tokens error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch queue tokens.' });
  }
};

/**
 * PUT /api/tokens/:id/call
 * Call the next token (admin - mark as called)
 */
const callToken = async (req, res) => {
  const client = await getClient();
  
  try {
    const { id } = req.params;
    
    await client.query('BEGIN');

    // Fetch first, then update
    const existing = await client.query(
      `SELECT * FROM tokens WHERE id = $1 AND status = 'waiting'`,
      [id]
    );

    if (existing.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        message: 'Token not found or not in waiting status.'
      });
    }

    await client.query(
      `UPDATE tokens SET status = 'called', called_at = datetime('now') WHERE id = $1`,
      [id]
    );

    const token = existing.rows[0];
    token.status = 'called';
    token.called_at = new Date().toISOString();

    // Update queue's now_serving
    await client.query(
      `UPDATE queues SET now_serving = $1, updated_at = datetime('now') WHERE id = $2`,
      [token.position, token.queue_id]
    );

    // Create notification for the user
    await client.query(
      `INSERT INTO notifications (user_id, title, message, type, data)
       VALUES ($1, 'Your Turn!', $2, 'turn_called', $3)`,
      [
        token.user_id,
        `Token ${token.token_number} has been called! Please proceed to the counter.`,
        JSON.stringify({ token_id: token.id, queue_id: token.queue_id })
      ]
    );

    // Notify the next 3 people that their turn is approaching
    const upcomingTokens = await client.query(
      `SELECT id, user_id, token_number, position FROM tokens 
       WHERE queue_id = $1 AND status = 'waiting' AND position > $2
       ORDER BY is_priority DESC, position ASC LIMIT 3`,
      [token.queue_id, token.position]
    );

    for (const upcoming of upcomingTokens.rows) {
      const positionsAhead = upcoming.position - token.position;
      if (positionsAhead <= 3) {
        await client.query(
          `INSERT INTO notifications (user_id, title, message, type, data)
           VALUES ($1, 'Turn Approaching', $2, 'turn_approaching', $3)`,
          [
            upcoming.user_id,
            `Your turn is approaching! You are ${positionsAhead} position(s) away. Token: ${upcoming.token_number}`,
            JSON.stringify({ token_id: upcoming.id, queue_id: token.queue_id, positions_ahead: positionsAhead })
          ]
        );
      }
    }

    await client.query('COMMIT');

    // Emit real-time updates
    const io = req.app.get('io');
    if (io) {
      io.to(`queue-${token.queue_id}`).emit('token-called', {
        queueId: token.queue_id,
        token: {
          id: token.id,
          tokenNumber: token.token_number,
          position: token.position,
          userId: token.user_id
        }
      });

      // Notify specific user
      io.to(`user-${token.user_id}`).emit('your-turn', {
        tokenNumber: token.token_number,
        queueId: token.queue_id
      });
    }

    res.json({
      success: true,
      message: `Token ${token.token_number} has been called.`,
      data: token
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Call token error:', error);
    res.status(500).json({ success: false, message: 'Failed to call token.' });
  } finally {
    client.release();
  }
};

/**
 * PUT /api/tokens/:id/serve
 * Mark token as being served (admin)
 */
const serveToken = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await query(
      `SELECT * FROM tokens WHERE id = $1 AND status = 'called'`,
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Token not found or not called.' });
    }

    await query(
      `UPDATE tokens SET status = 'serving', serving_at = datetime('now') WHERE id = $1`,
      [id]
    );

    const token = { ...existing.rows[0], status: 'serving' };

    res.json({
      success: true,
      message: `Token ${token.token_number} is now being served.`,
      data: token
    });
  } catch (error) {
    console.error('Serve token error:', error);
    res.status(500).json({ success: false, message: 'Failed to serve token.' });
  }
};

/**
 * PUT /api/tokens/:id/complete
 * Mark token as completed (admin)
 */
const completeToken = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await query(
      `SELECT * FROM tokens WHERE id = $1 AND status IN ('called', 'serving')`,
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Token not found or cannot be completed.' });
    }

    await query(
      `UPDATE tokens SET status = 'completed', completed_at = datetime('now') WHERE id = $1`,
      [id]
    );

    const token = { ...existing.rows[0], status: 'completed' };

    // Emit real-time update
    if (req.app.get('io')) {
      req.app.get('io').to(`queue-${token.queue_id}`).emit('queue-update', {
        type: 'token-completed',
        queueId: token.queue_id,
        tokenId: token.id
      });
    }

    res.json({
      success: true,
      message: `Token ${token.token_number} completed.`,
      data: token
    });
  } catch (error) {
    console.error('Complete token error:', error);
    res.status(500).json({ success: false, message: 'Failed to complete token.' });
  }
};

/**
 * PUT /api/tokens/:id/skip
 * Skip a token (admin)
 */
const skipToken = async (req, res) => {
  try {
    const { id } = req.params;

    const existing = await query(
      `SELECT * FROM tokens WHERE id = $1 AND status IN ('waiting', 'called')`,
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Token not found or cannot be skipped.' });
    }

    await query(
      `UPDATE tokens SET status = 'skipped', completed_at = datetime('now') WHERE id = $1`,
      [id]
    );

    const token = { ...existing.rows[0], status: 'skipped' };

    // Notify user
    await query(
      `INSERT INTO notifications (user_id, title, message, type)
       VALUES ($1, 'Token Skipped', $2, 'warning')`,
      [token.user_id, `Your token ${token.token_number} has been skipped. Please contact the counter for assistance.`]
    );

    // Emit real-time update
    if (req.app.get('io')) {
      req.app.get('io').to(`queue-${token.queue_id}`).emit('queue-update', {
        type: 'token-skipped',
        queueId: token.queue_id,
        tokenId: token.id
      });
    }

    res.json({
      success: true,
      message: `Token ${token.token_number} skipped.`,
      data: token
    });
  } catch (error) {
    console.error('Skip token error:', error);
    res.status(500).json({ success: false, message: 'Failed to skip token.' });
  }
};

/**
 * PUT /api/tokens/:id/priority
 * Set emergency priority for a token (admin)
 */
const setPriority = async (req, res) => {
  try {
    const { id } = req.params;
    const { is_priority, priority_reason } = req.body;

    const existing = await query(
      `SELECT * FROM tokens WHERE id = $1 AND status = 'waiting'`,
      [id]
    );

    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Token not found or not waiting.' });
    }

    const priorityVal = is_priority !== false ? 1 : 0;
    await query(
      `UPDATE tokens SET is_priority = $1, priority_reason = $2 WHERE id = $3`,
      [priorityVal, priority_reason || 'Emergency', id]
    );

    const token = { ...existing.rows[0], is_priority: priorityVal, priority_reason: priority_reason || 'Emergency' };

    // Emit real-time update
    if (req.app.get('io')) {
      req.app.get('io').to(`queue-${token.queue_id}`).emit('queue-update', {
        type: 'priority-changed',
        queueId: token.queue_id,
        tokenId: token.id,
        isPriority: token.is_priority
      });
    }

    res.json({
      success: true,
      message: `Token ${token.token_number} priority ${token.is_priority ? 'enabled' : 'disabled'}.`,
      data: token
    });
  } catch (error) {
    console.error('Set priority error:', error);
    res.status(500).json({ success: false, message: 'Failed to set priority.' });
  }
};

/**
 * PUT /api/tokens/call-next/:queueId
 * Automatically call the next waiting token in queue (admin)
 */
const callNextToken = async (req, res) => {
  const client = await getClient();
  
  try {
    const { queueId } = req.params;
    
    await client.query('BEGIN');

    // Complete any currently serving tokens
    await client.query(
      `UPDATE tokens SET status = 'completed', completed_at = datetime('now')
       WHERE queue_id = $1 AND status IN ('called', 'serving')`,
      [queueId]
    );

    // Get next waiting token (priority first, then by position)
    const nextToken = await client.query(
      `SELECT * FROM tokens 
       WHERE queue_id = $1 AND status = 'waiting'
       ORDER BY is_priority DESC, position ASC 
       LIMIT 1`,
      [queueId]
    );

    if (nextToken.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false,
        message: 'No more tokens waiting in this queue.'
      });
    }

    const token = nextToken.rows[0];

    // Update token status
    await client.query(
      `UPDATE tokens SET status = 'called', called_at = datetime('now') WHERE id = $1`,
      [token.id]
    );

    // Update queue's now_serving
    await client.query(
      `UPDATE queues SET now_serving = $1, updated_at = datetime('now') WHERE id = $2`,
      [token.position, queueId]
    );

    // Create notification
    await client.query(
      `INSERT INTO notifications (user_id, title, message, type, data)
       VALUES ($1, 'Your Turn!', $2, 'turn_called', $3)`,
      [
        token.user_id,
        `Token ${token.token_number} has been called! Please proceed to the counter.`,
        JSON.stringify({ token_id: token.id, queue_id: queueId })
      ]
    );

    await client.query('COMMIT');

    // Emit real-time updates
    const io = req.app.get('io');
    if (io) {
      io.to(`queue-${queueId}`).emit('token-called', {
        queueId: parseInt(queueId),
        token: {
          id: token.id,
          tokenNumber: token.token_number,
          position: token.position,
          userId: token.user_id
        }
      });

      io.to(`user-${token.user_id}`).emit('your-turn', {
        tokenNumber: token.token_number,
        queueId: parseInt(queueId)
      });
    }

    res.json({
      success: true,
      message: `Token ${token.token_number} has been called.`,
      data: { ...token, status: 'called', called_at: new Date() }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Call next token error:', error);
    res.status(500).json({ success: false, message: 'Failed to call next token.' });
  } finally {
    client.release();
  }
};

module.exports = {
  bookToken, getMyTokens, getTokenHistory, cancelToken,
  getQueueTokens, callToken, serveToken, completeToken,
  skipToken, setPriority, callNextToken
};
