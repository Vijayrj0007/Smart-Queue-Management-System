/**
 * Location Controller
 * Handles CRUD operations for locations (hospitals, clinics, offices)
 */
const { query } = require('../config/db');

/**
 * GET /api/locations
 * List all active locations with optional filters
 */
const getLocations = async (req, res) => {
  try {
    const { type, city, search, page = 1, limit = 12 } = req.query;
    const offset = (page - 1) * limit;
    let conditions = ['l.is_active = 1'];
    let params = [];
    let paramCount = 0;

    if (type) {
      paramCount++;
      conditions.push(`l.type = $${paramCount}`);
      params.push(type);
    }
    if (city) {
      paramCount++;
      conditions.push(`l.city LIKE $${paramCount}`);
      params.push(`%${city}%`);
    }
    if (search) {
      paramCount++;
      conditions.push(`(l.name LIKE $${paramCount} OR l.description LIKE $${paramCount})`);
      params.push(`%${search}%`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    // Get total count
    const countResult = await query(
      `SELECT COUNT(*) as count FROM locations l ${whereClause}`,
      params
    );
    const total = parseInt(countResult.rows[0].count);

    // Get locations with queue count
    paramCount++;
    params.push(parseInt(limit));
    paramCount++;
    params.push(parseInt(offset));

    const result = await query(
      `SELECT l.*, 
        COUNT(q.id) as queue_count,
        COALESCE(SUM(CASE WHEN q.status = 'active' THEN 1 ELSE 0 END), 0) as active_queues
       FROM locations l
       LEFT JOIN queues q ON q.location_id = l.id
       ${whereClause}
       GROUP BY l.id
       ORDER BY l.created_at DESC
       LIMIT $${paramCount - 1} OFFSET $${paramCount}`,
      params
    );

    res.json({
      success: true,
      data: {
        locations: result.rows,
        pagination: {
          total,
          page: parseInt(page),
          limit: parseInt(limit),
          totalPages: Math.ceil(total / limit)
        }
      }
    });
  } catch (error) {
    console.error('Get locations error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch locations.' });
  }
};

/**
 * GET /api/locations/:id
 * Get location detail with its queues
 */
const getLocationById = async (req, res) => {
  try {
    const { id } = req.params;

    const locationResult = await query(
      `SELECT l.*, u.name as admin_name 
       FROM locations l 
       LEFT JOIN users u ON u.id = l.admin_id
       WHERE l.id = $1`,
      [id]
    );

    if (locationResult.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Location not found.' });
    }

    // Get queues with current waiting count
    const queuesResult = await query(
      `SELECT q.*,
        COUNT(CASE WHEN t.status = 'waiting' THEN 1 END) as waiting_count,
        COUNT(CASE WHEN t.status = 'serving' THEN 1 END) as serving_count,
        COUNT(CASE WHEN t.status IN ('completed', 'skipped') AND date(t.booked_at) = date('now') THEN 1 END) as today_served
       FROM queues q
       LEFT JOIN tokens t ON t.queue_id = q.id AND date(t.booked_at) = date('now')
       WHERE q.location_id = $1
       GROUP BY q.id
       ORDER BY q.created_at`,
      [id]
    );

    res.json({
      success: true,
      data: {
        location: locationResult.rows[0],
        queues: queuesResult.rows
      }
    });
  } catch (error) {
    console.error('Get location error:', error);
    res.status(500).json({ success: false, message: 'Failed to fetch location.' });
  }
};

/**
 * POST /api/locations
 * Create a new location (admin only)
 */
const createLocation = async (req, res) => {
  try {
    const { name, type, description, address, city, state, zip_code, phone, email, image_url, operating_hours } = req.body;

    const result = await query(
      `INSERT INTO locations (name, type, description, address, city, state, zip_code, phone, email, image_url, operating_hours, admin_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       RETURNING *`,
      [name, type, description, address, city, state, zip_code, phone, email, image_url,
       JSON.stringify(operating_hours || { open: '09:00', close: '17:00', days: ['Mon','Tue','Wed','Thu','Fri'] }),
       req.user.id]
    );

    res.status(201).json({
      success: true,
      message: 'Location created successfully.',
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Create location error:', error);
    res.status(500).json({ success: false, message: 'Failed to create location.' });
  }
};

/**
 * PUT /api/locations/:id
 * Update a location (admin only)
 */
const updateLocation = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, type, description, address, city, state, zip_code, phone, email, image_url, operating_hours, is_active } = req.body;

    const result = await query(
      `UPDATE locations SET 
        name = COALESCE($1, name),
        type = COALESCE($2, type),
        description = COALESCE($3, description),
        address = COALESCE($4, address),
        city = COALESCE($5, city),
        state = COALESCE($6, state),
        zip_code = COALESCE($7, zip_code),
        phone = COALESCE($8, phone),
        email = COALESCE($9, email),
        image_url = COALESCE($10, image_url),
        operating_hours = COALESCE($11, operating_hours),
        is_active = COALESCE($12, is_active),
        updated_at = datetime('now')
       WHERE id = $13
       RETURNING *`,
      [name, type, description, address, city, state, zip_code, phone, email, image_url,
       operating_hours ? JSON.stringify(operating_hours) : null, is_active, id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Location not found.' });
    }

    res.json({
      success: true,
      message: 'Location updated successfully.',
      data: result.rows[0]
    });
  } catch (error) {
    console.error('Update location error:', error);
    res.status(500).json({ success: false, message: 'Failed to update location.' });
  }
};

/**
 * DELETE /api/locations/:id
 * Delete a location (admin only)
 */
const deleteLocation = async (req, res) => {
  try {
    const { id } = req.params;

    // Fetch before delete since SQLite RETURNING on DELETE is complex
    const existing = await query('SELECT id, name FROM locations WHERE id = $1', [id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Location not found.' });
    }

    await query('DELETE FROM locations WHERE id = $1', [id]);

    res.json({
      success: true,
      message: `Location "${existing.rows[0].name}" deleted successfully.`
    });
  } catch (error) {
    console.error('Delete location error:', error);
    res.status(500).json({ success: false, message: 'Failed to delete location.' });
  }
};

module.exports = { getLocations, getLocationById, createLocation, updateLocation, deleteLocation };
