// routes/health.js
const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const Article = require('../models/Article');

router.get('/', async (req, res) => {
  const startTime = Date.now();
  
  try {
    const dbState = mongoose.connection.readyState;
    const dbStatus = ['disconnected', 'connected', 'connecting', 'disconnecting'][dbState] || 'unknown';
    
    let articleCount = 'unknown';
    let dbQueryOk = false;
    
    if (dbStatus === 'connected') {
      try {
        articleCount = await Article.countDocuments().maxTimeMS(5000);
        dbQueryOk = true;
      } catch (err) {
        console.warn('DB query failed:', err.message);
      }
    }
    
    const responseTime = Date.now() - startTime;
    const isHealthy = dbStatus === 'connected' && dbQueryOk;
    
    res.status(isHealthy ? 200 : 503).json({
      status: isHealthy ? 'healthy' : 'unhealthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      responseTime,
      database: {
        status: dbStatus,
        queryOk: dbQueryOk,
        articleCount
      },
      memory: process.memoryUsage(),
      version: process.version,
      environment: process.env.NODE_ENV || 'development'
    });
    
  } catch (error) {
    console.error('Health check error:', error);
    res.status(503).json({
      status: 'error',
      timestamp: new Date().toISOString(),
      error: error.message,
      responseTime: Date.now() - startTime
    });
  }
});

module.exports = router;