/**
 * Analytics Controller
 * Dashboard statistics and reporting for admin
 */
const { query } = require('../config/db');

/**
 * GET /api/analytics/dashboard
 * Get overall dashboard statistics
 */
const getDashboardStats = async (req, res) => {
  try {
    // Today's stats
    const todayStats = await query(`
      SELECT 
        COUNT(*) as total_tokens_today,
        COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed_today,
        COUNT(CASE WHEN status = 'waiting' THEN 1 END) as waiting_now,
        COUNT(CASE WHEN status IN ('called', 'serving') THEN 1 END) as serving_now,
        COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as cancelled_today,
        COUNT(CASE WHEN status = 'skipped' THEN 1 END) as skipped_today,
        COALESCE(ROUND(AVG(
          CASE WHEN status = 'completed' AND completed_at IS NOT NULL AND called_at IS NOT NULL
          THEN (julianday(completed_at) - julianday(called_at)) * 1440 END
        ), 1), 0) as avg_service_time,
        COALESCE(ROUND(AVG(
          CASE WHEN status = 'completed' AND called_at IS NOT NULL AND booked_at IS NOT NULL
          THEN (julianday(called_at) - julianday(booked_at)) * 1440 END
        ), 1), 0) as avg_wait_time
      FROM tokens
      WHERE date(booked_at) = date('now')
    `);

    // Active queues count
    const activeQueues = await query(
      `SELECT COUNT(*) as count FROM queues WHERE status = 'active'`
    );

    // Total locations
    const totalLocations = await query(
      `SELECT COUNT(*) as count FROM locations WHERE is_active = 1`
    );

    // Total users
    const totalUsers = await query(
      `SELECT COUNT(*) as count FROM users WHERE role = 'user'`
    );

    // Busiest queues today
    const busiestQueues = await query(`
      SELECT q.id, q.name, l.name as location_name,
        COUNT(t.id) as token_count,
        COUNT(CASE WHEN t.status = 'waiting' THEN 1 END) as waiting_count
      FROM queues q
      JOIN locations l ON l.id = q.location_id
      LEFT JOIN tokens t ON t.queue_id = q.id AND date(t.booked_at) = date('now')
      WHERE q.status = 'active'
      GROUP BY q.id, q.name, l.name
      ORDER BY token_count DESC
      LIMIT 5
    `);

    // Recent activity
    const recentActivity = await query(`
      SELECT t.token_number, t.status, t.booked_at, t.called_at, t.completed_at,
             u.name as user_name, q.name as queue_name
      FROM tokens t
      JOIN users u ON u.id = t.user_id
      JOIN queues q ON q.id = t.queue_id
      WHERE date(t.booked_at) = date('now')
      ORDER BY t.booked_at DESC
      LIMIT 10
    `);

    res.json({
      success: true,
      data: {
        today: todayStats.rows[0],
        activeQueues: parseInt(activeQueues.rows[0].count),
        totalLocations: parseInt(totalLocations.rows[0].count),
        totalUsers: parseInt(totalUsers.rows[0].count),
        busiestQueues: busiestQueues.rows,
        recentActivity: recentActivity.rows
      }
    });
  } catch (error) {
    console.error('Dashboard stats error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch dashboard stats.' });
  }
};

/**
 * GET /api/analytics/daily
 * Get daily token counts for the past N days
 */
const getDailyStats = async (req, res) => {
  try {
    const { days = 7 } = req.query;

    const result = await query(`
      SELECT 
        date(booked_at) as date,
        COUNT(*) as total,
        COUNT(CASE WHEN status = 'completed' THEN 1 END) as completed,
        COUNT(CASE WHEN status = 'cancelled' THEN 1 END) as cancelled,
        COUNT(CASE WHEN status = 'skipped' THEN 1 END) as skipped,
        COALESCE(ROUND(AVG(
          CASE WHEN status = 'completed' AND called_at IS NOT NULL AND booked_at IS NOT NULL
          THEN (julianday(called_at) - julianday(booked_at)) * 1440 END
        ), 1), 0) as avg_wait_time
      FROM tokens
      WHERE booked_at >= date('now', '-' || $1 || ' days')
      GROUP BY date(booked_at)
      ORDER BY date DESC
    `, [parseInt(days)]);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Daily stats error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch daily stats.' });
  }
};

/**
 * GET /api/analytics/wait-times
 * Get average wait times per queue
 */
const getWaitTimeStats = async (req, res) => {
  try {
    const result = await query(`
      SELECT q.id, q.name as queue_name, l.name as location_name,
        COUNT(t.id) as total_tokens,
        COALESCE(ROUND(AVG(
          CASE WHEN t.status = 'completed' AND t.called_at IS NOT NULL AND t.booked_at IS NOT NULL
          THEN (julianday(t.called_at) - julianday(t.booked_at)) * 1440 END
        ), 1), 0) as avg_wait_time,
        COALESCE(ROUND(AVG(
          CASE WHEN t.status = 'completed' AND t.completed_at IS NOT NULL AND t.called_at IS NOT NULL
          THEN (julianday(t.completed_at) - julianday(t.called_at)) * 1440 END
        ), 1), 0) as avg_service_time,
        COALESCE(MAX(
          CASE WHEN t.status = 'completed' AND t.called_at IS NOT NULL AND t.booked_at IS NOT NULL
          THEN (julianday(t.called_at) - julianday(t.booked_at)) * 1440 END
        ), 0) as max_wait_time
      FROM queues q
      JOIN locations l ON l.id = q.location_id
      LEFT JOIN tokens t ON t.queue_id = q.id AND t.booked_at >= date('now', '-7 days')
      GROUP BY q.id, q.name, l.name
      ORDER BY avg_wait_time DESC
    `);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Wait time stats error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch wait time stats.' });
  }
};

/**
 * GET /api/analytics/hourly
 * Get hourly distribution of tokens for today
 */
const getHourlyStats = async (req, res) => {
  try {
    const result = await query(`
      SELECT 
        cast(strftime('%H', booked_at) as integer) as hour,
        COUNT(*) as count
      FROM tokens
      WHERE date(booked_at) = date('now')
      GROUP BY strftime('%H', booked_at)
      ORDER BY hour
    `);

    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    console.error('Hourly stats error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch hourly stats.' });
  }
};

module.exports = { getDashboardStats, getDailyStats, getWaitTimeStats, getHourlyStats };
