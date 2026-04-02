/**
 * Notification Controller
 * Handles push notification subscriptions and notification management
 */
const { query } = require('../config/db');

/**
 * POST /api/notifications/subscribe
 * Subscribe to push notifications
 */
const subscribe = async (req, res) => {
  try {
    const { subscription } = req.body;

    await query(
      'UPDATE users SET push_subscription = $1 WHERE id = $2',
      [JSON.stringify(subscription), req.user.id]
    );

    res.json({
      success: true,
      message: 'Subscribed to push notifications.'
    });
  } catch (error) {
    console.error('Subscribe error:', error);
    res.status(500).json({ success: false, message: 'Failed to subscribe.' });
  }
};

/**
 * GET /api/notifications
 * Get user's notifications
 */
const getNotifications = async (req, res) => {
  try {
    const { page = 1, limit = 20, unread_only } = req.query;
    const offset = (page - 1) * limit;

    let conditions = ['user_id = $1'];
    let params = [req.user.id];

    if (unread_only === 'true') {
      conditions.push('is_read = false');
    }

    const countResult = await query(
      `SELECT COUNT(*) FROM notifications WHERE ${conditions.join(' AND ')}`,
      params
    );

    params.push(limit, offset);
    const result = await query(
      `SELECT * FROM notifications 
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    // Unread count
    const unreadResult = await query(
      'SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND is_read = false',
      [req.user.id]
    );

    res.json({
      success: true,
      data: {
        notifications: result.rows,
        unreadCount: parseInt(unreadResult.rows[0].count),
        pagination: {
          total: parseInt(countResult.rows[0].count),
          page: parseInt(page),
          limit: parseInt(limit),
          totalPages: Math.ceil(parseInt(countResult.rows[0].count) / limit)
        }
      }
    });
  } catch (error) {
    console.error('Get notifications error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch notifications.' });
  }
};

/**
 * PUT /api/notifications/:id/read
 * Mark a notification as read
 */
const markAsRead = async (req, res) => {
  try {
    const { id } = req.params;

    await query(
      'UPDATE notifications SET is_read = true WHERE id = $1 AND user_id = $2',
      [id, req.user.id]
    );

    res.json({ success: true, message: 'Notification marked as read.' });
  } catch (error) {
    console.error('Mark as read error:', error);
    res.status(500).json({ success: false, message: 'Failed to mark notification.' });
  }
};

/**
 * PUT /api/notifications/read-all
 * Mark all notifications as read
 */
const markAllAsRead = async (req, res) => {
  try {
    await query(
      'UPDATE notifications SET is_read = true WHERE user_id = $1 AND is_read = false',
      [req.user.id]
    );

    res.json({ success: true, message: 'All notifications marked as read.' });
  } catch (error) {
    console.error('Mark all as read error:', error);
    res.status(500).json({ success: false, message: 'Failed to mark notifications.' });
  }
};

module.exports = { subscribe, getNotifications, markAsRead, markAllAsRead };
