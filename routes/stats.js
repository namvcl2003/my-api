// routes/stats.js
const express = require('express');
const router = express.Router();
const Article = require('../models/Article');

router.get('/', async (req, res) => {
  try {
    const stats = await Article.getStats();
    res.json(stats);
  } catch (error) {
    console.error('Error fetching stats:', error);
    res.status(500).json({
      error: 'Lỗi khi lấy thống kê',
      message: error.message
    });
  }
});

module.exports = router;