/**
 * Socket.io Real-time Handler
 * Manages WebSocket connections for live queue updates
 */
const jwt = require('jsonwebtoken');

/**
 * Initialize Socket.io event handlers
 * @param {import('socket.io').Server} io - Socket.io server instance
 */
const initializeSocket = (io) => {
  // Authentication middleware for socket connections
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    
    if (token) {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        socket.user = decoded;
      } catch (err) {
        // Allow connection without auth for public queue viewing
        socket.user = null;
      }
    }
    
    next();
  });

  io.on('connection', (socket) => {
    console.log(`🔌 Socket connected: ${socket.id} ${socket.user ? `(User: ${socket.user.name})` : '(Anonymous)'}`);

    // If authenticated, join personal room for notifications
    if (socket.user) {
      socket.join(`user-${socket.user.id}`);
      console.log(`   → Joined room: user-${socket.user.id}`);
    }

    /**
     * Join a queue room for live updates
     * @param {Object} data - { queueId: number }
     */
    socket.on('join-queue', (data) => {
      const { queueId } = data;
      if (queueId) {
        socket.join(`queue-${queueId}`);
        console.log(`   → ${socket.id} joined queue-${queueId}`);
        
        // Acknowledge join
        socket.emit('joined-queue', { 
          queueId, 
          message: `Connected to queue ${queueId} updates` 
        });
      }
    });

    /**
     * Leave a queue room
     * @param {Object} data - { queueId: number }
     */
    socket.on('leave-queue', (data) => {
      const { queueId } = data;
      if (queueId) {
        socket.leave(`queue-${queueId}`);
        console.log(`   → ${socket.id} left queue-${queueId}`);
      }
    });

    /**
     * Join admin room for all location updates
     */
    socket.on('join-admin', (data) => {
      if (socket.user && socket.user.role === 'admin') {
        const { locationId } = data || {};
        if (locationId) {
          socket.join(`admin-location-${locationId}`);
          console.log(`   → Admin ${socket.user.name} joined location-${locationId}`);
        }
        socket.join('admin-room');
        console.log(`   → Admin ${socket.user.name} joined admin-room`);
      }
    });

    /**
     * Ping/pong for connection health check
     */
    socket.on('ping-server', () => {
      socket.emit('pong-server', { timestamp: Date.now() });
    });

    /**
     * Handle disconnection
     */
    socket.on('disconnect', (reason) => {
      console.log(`🔌 Socket disconnected: ${socket.id} (${reason})`);
    });

    /**
     * Handle errors
     */
    socket.on('error', (error) => {
      console.error(`❌ Socket error for ${socket.id}:`, error.message);
    });
  });

  // Log connection stats periodically
  setInterval(() => {
    const connectedSockets = io.sockets.sockets.size;
    if (connectedSockets > 0) {
      console.log(`📊 Active socket connections: ${connectedSockets}`);
    }
  }, 60000); // Every minute

  return io;
};

module.exports = { initializeSocket };
